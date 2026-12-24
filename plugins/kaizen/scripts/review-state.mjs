// Kaizen — review state per branch, read by the PreToolUse hook that guards `git push`.
//
// The review itself is agent-skills': its five-axis skill (`/review` loads `code-review-and-quality`
// through the Skill tool) or its `code-reviewer` persona (`/ship` launches it as a subagent). Kaizen never
// asks the agent to declare a review: the hooks see the skill or the persona run, read the verdict it
// wrote once it is over (review-turns.mjs, review-reader.mjs) and record the tree it reviewed. At push time,
// that tree is compared to HEAD: beyond `review.max_unreviewed_lines` lines changed since, the push waits for
// a new review. A review whose verdict cannot be read (`unread`, 1.7.1) counts as none.
//
// Skipping the review is the user's call: the push is stopped once so Claude asks them, the review
// first; pushing again reaches Claude Code's own permission prompt, which Claude cannot answer.
//
// Accepted limit: these gates stop forgetfulness and drift, not an agent set on bypassing them (the
// PreToolUse hook does refuse direct writes to these state files).

import { riskOf } from './agentskills.mjs';
import { linesSince } from './criteria.mjs';
import { SEVERITIES } from './review-reader.mjs';
import { changedLines, defaultBranch, diffBase, git, loadConfig, logFriction, readState, worktreeTree, writeState } from './lib.mjs';

export const VERDICTS = ['ready', 'concerns', 'blocked', 'unread'];
const PENDING_MAX_AGE_MS = 6 * 3600 * 1000;
const OFFER_MAX_AGE_MS = 30 * 60 * 1000;

const readJson = readState;
const writeJson = writeState;

export function currentBranch(root) {
  const b = git(root, ['rev-parse', '--abbrev-ref', 'HEAD'], { allowFail: true });
  return b && b !== 'HEAD' ? b : null;
}

// Merge base of `ref` with the default branch (diffBase is HEAD's).
function baseOf(root, ref) {
  if (ref === 'HEAD') return diffBase(root);
  const def = defaultBranch(root);
  if (!def) return null;
  for (const b of [`origin/${def}`, def]) {
    const mb = git(root, ['merge-base', ref, b], { allowFail: true });
    if (mb) return mb;
  }
  return null;
}

function branchLines(root, config, ref = 'HEAD') {
  const base = baseOf(root, ref);
  return base ? changedLines(root, base, ref, config.pr.ignore) ?? 0 : 0;
}

// What a review reads: the branch, its commit and the working tree, now.
export function snapshotOf(root) {
  return { branch: currentBranch(root), head: git(root, ['rev-parse', 'HEAD']), tree: worktreeTree(root) };
}

// --- agent-skills' review, seen by the hooks ------------------------------------------------------------

// The review skill through the Skill tool, or the code-reviewer persona through the Agent tool.
// Embedded in Kaizen, agent-skills' skill and persona are `kaizen:…`; enabled on its own, `agent-skills:…`.
const REVIEW_SKILL = /^((kaizen|agent-skills):)?code-review-and-quality$/;
const REVIEWER_AGENT = /^((kaizen|agent-skills):)?code-reviewer$/;
export function reviewSourceOf(toolName, toolInput = {}) {
  if (/^(Agent|Task)$/.test(String(toolName)) && REVIEWER_AGENT.test(String(toolInput.subagent_type || ''))) return 'code-reviewer';
  if (toolName === 'Skill' && REVIEW_SKILL.test(String(toolInput.skill || toolInput.name || toolInput.command || '').replace(/^\//, ''))) return 'code-review-and-quality';
  return null;
}

// The review's text is read by review-reader.mjs, for the hooks, `kaizen evidence` and the reviewer evaluation.
export { findingsOf, verdictOf } from './review-reader.mjs';
const counts = (f) => (f ? Object.fromEntries(SEVERITIES.map((s) => [s, f[s] || 0])) : null);

// The reviews under way in this checkout, kept in `review-pending.json` until they are over (settleReview,
// review-turns.mjs). One mark: { session, source, branch, at } and
//   the skill    (source `code-review-and-quality`) `snapshot` once a turn ended with its background work still
//                running; `unread` once its last message gave no verdict (a later one may); `result` when it ended
//                on another branch; `elsewhere` when the branch changed while it ran;
//   the personas launched in the background: `agents: [{ task, call, model, snapshot, gone }]`, beside the skill or alone.
// The Skill tool returns before the review is written: the PostToolUse hook leaves the mark.
export const setPendingReview = (root, mark) => writeJson(root, 'review-pending.json', mark);
export const isSkillMark = (mark) => Boolean(mark) && mark.source !== 'code-reviewer';

export function markPendingReview(root, { session = null, source }) {
  const agents = pendingReview(root, session)?.agents;
  setPendingReview(root, { session, source, branch: currentBranch(root), at: new Date().toISOString(), ...(agents ? { agents } : {}) });
}

// The persona launched in the background: its review comes with its notification, for the code it was launched on.
// While the review skill reviews this branch it is one of its checks: the skill's own message is the review.
export function markPendingAgent(root, { session = null, source, task, call = null, model = null }) {
  const mark = pendingReview(root, session);
  const at = new Date().toISOString();
  const snapshot = { ...snapshotOf(root), at };
  const running = isSkillMark(mark) && !mark.unread && !mark.result && !mark.elsewhere;
  if (running && (reviewedBranch(mark) === snapshot.branch || (!mark.snapshot && mark.branch === defaultBranch(root)))) return;
  // The skill's own mark keeps its date: it says which work the skill started.
  const base = isSkillMark(mark) ? mark : { session, source, branch: snapshot.branch, at };
  setPendingReview(root, { ...base, agents: [...(mark?.agents || []), { task, call, model, snapshot }] });
}
const reviewedBranch = (mark) => mark.snapshot?.branch ?? mark.branch;

// The mark of `session` (any session when not given), without what has expired: an agent that never returns.
export function pendingReview(root, session = null) {
  const p = readJson(root, 'review-pending.json', null);
  if (!p || (p.session && session && p.session !== session)) return null;
  const fresh = (at) => Date.now() - Date.parse(at) <= PENDING_MAX_AGE_MS;
  const agents = p.agents?.filter((a) => fresh(a.snapshot?.at));
  const skill = isSkillMark(p) && fresh(p.at);
  if (!skill && !agents?.length) return null;
  return { ...p, ...(skill ? {} : { source: 'code-reviewer' }), ...(agents ? { agents } : {}) };
}

// Records the review of the current branch; null when `snapshot` was taken on another one.
// `snapshot`: what the review read, when it is not the working tree of now; `launched`: when, for a persona in the
// background.
// `model`: the model the hook saw run the review (null when it could not see one).
// `findings`: findingsOf's result (1.7.0) — the counts kept with the review, the Critical and Required
// titles logged with the event: friction.jsonl is the reviews' history (`kaizen learn suggest` compares a
// review with the next one on the branch), reviews.json only the last one.
export function recordReview(root, { verdict, source, session = null, model = null, findings = null, snapshot = null, launched = null }) {
  const branch = currentBranch(root);
  if (!branch || (snapshot && snapshot.branch !== branch)) return null;
  if (!VERDICTS.includes(verdict)) throw new Error(`verdict expected: ${VERDICTS.join(' | ')}`);
  // Nothing was read: its findings are unknown, not zero.
  if (verdict === 'unread') findings = null;
  const state = readJson(root, 'reviews.json', {});
  const entry = { ...(snapshot ? { branch: snapshot.branch, head: snapshot.head, tree: snapshot.tree } : snapshotOf(root)), verdict, depth: 'agent-skills', reviewers: [source], model, session, findings: counts(findings), at: new Date().toISOString(), ...(launched ? { launched } : {}) };
  state[branch] = entry;
  writeJson(root, 'reviews.json', state);
  const titles = findings ? findings.items.filter((i) => i.severity === 'critical' || i.severity === 'required').slice(0, 10).map((i) => `${i.severity}: ${i.text.slice(0, 160)}`) : [];
  logFriction(root, { gate: 'push', kind: verdict === 'unread' ? 'review_unread' : 'review_recorded', depth: entry.depth, verdict, branch, head: entry.head, ...(findings ? { findings: entry.findings, titles } : {}) });
  return entry;
}

// The review recorded for the current branch.
export function recordOf(root) {
  const branch = currentBranch(root);
  return branch ? readJson(root, 'reviews.json', {})[branch] || null : null;
}

// A review of the current branch started in this checkout and not over, in words; else null. The session that made
// the record `rec` may await another one; one of another session counts when it started after the record.
export function reviewUnderWay(root, rec) {
  const p = pendingReview(root);
  const branch = currentBranch(root);
  if (!p || !branch) return null;
  const awaited = (isSkillMark(p) && !p.unread && reviewedBranch(p) === branch) || p.agents?.some((a) => !a.gone && a.snapshot.branch === branch);
  if (!awaited || (p.session !== rec?.session && Date.parse(p.at) < Date.parse(rec?.at))) return null;
  return `a review started at ${p.at} is not over: it is recorded when the background work it started is done. Stop what will not end; if its session was closed, run /kaizen:review again`;
}

const UNREAD = 'the last review has no verdict Kaizen can read: run /kaizen:review again and end it with "Verdict: APPROVE" or "Verdict: REQUEST CHANGES"';

// Why a recorded review does not clear its branch, whatever changed since; null when it does. Shared by
// `kaizen evidence` and `status`. The push gate stops on `blocked` and `unread` only.
export function reviewHolds(rec) {
  if (!rec) return null;
  if (rec.verdict === 'unread') return UNREAD;
  if (rec.verdict === 'blocked') return 'the last review found Critical issues (verdict blocked): fix them, then review again';
  const required = Number(rec.findings?.required) || 0;
  if (required) return `the last review has ${required} Required finding${required > 1 ? 's' : ''} open: fix ${required > 1 ? 'them' : 'it'}, then run /kaizen:review again`;
  return rec.verdict === 'concerns' ? 'the last review asks for changes (verdict concerns): make them, then run /kaizen:review again' : null;
}

// --- Practices a critical change calls for (1.6.0), seen run by the same hook -----------------------------
// agent-skills' doubt skill (`/kaizen:doubt` loads it) and its security skill or persona (`/kaizen:security`).
// Recorded per branch (`practices.json`): what ran, never what Claude says it did. `status` recommends the
// missing ones at risk critical.
const PRACTICES = [
  { practice: 'doubt', tool: /^Skill$/, name: /^((kaizen|agent-skills):)?doubt-driven-development$/ },
  { practice: 'security', tool: /^Skill$/, name: /^((kaizen|agent-skills):)?security-and-hardening$/ },
  { practice: 'security', tool: /^(Agent|Task)$/, name: /^((kaizen|agent-skills):)?security-auditor$/ },
];
export function practiceOf(toolName, toolInput = {}) {
  const name = String(toolInput.skill || toolInput.name || toolInput.command || toolInput.subagent_type || '').replace(/^\//, '');
  const hit = PRACTICES.find((p) => p.tool.test(String(toolName)) && p.name.test(name));
  return hit ? { practice: hit.practice, source: name } : null;
}

export function recordPractice(root, { practice, source }, { session = null } = {}) {
  const branch = currentBranch(root);
  if (!branch) return null;
  const state = readJson(root, 'practices.json', {});
  state[practice] = { at: new Date().toISOString(), head: git(root, ['rev-parse', 'HEAD'], { allowFail: true }), source, session };
  writeJson(root, 'practices.json', state);
  return state[practice];
}

export const practicesOf = (root) => readJson(root, 'practices.json', {});

// --- Heartbeat: proof that Claude Code runs Kaizen's hooks here -----------------------------------

export function recordHeartbeat(root, { session = null, source = null } = {}) {
  writeJson(root, 'hooks-seen.json', { at: new Date().toISOString(), session, source });
}

// --- Decision at push time ---------------------------------------------------------------------------

// Decides whether the current branch may be pushed at HEAD. Always { allowed, reason, ... }.
export function checkPush(root, config = loadConfig(root)) {
  const res = decidePush(root, config);
  // An unreviewed push is the user's call (Claude Code prompt), not a refusal to act on alone.
  if (!res.allowed) res.ask = true;
  return res;
}

function decidePush(root, config) {
  if (config.review.require_before_push === false) return { allowed: true, reason: 'review.require_before_push disabled' };
  const branch = currentBranch(root);
  const ref = 'HEAD';
  if (!branch) return { allowed: true, reason: 'detached HEAD' };
  if (branch === defaultBranch(root)) return { allowed: true, reason: 'default branch (guarded by the git plugin)' };
  if (!baseOf(root, ref)) return { allowed: true, reason: 'base not found' };
  const lines = branchLines(root, config, ref);
  if (!lines) return { allowed: true, reason: 'no code change on the branch' };

  // The tier sets the ceiling (1.6.0): exploration × risk.exploration_factor, critical 0 — a review covering
  // HEAD exactly, then the person confirms the push (`confirm`, the hook's prompt), reviewed or not.
  const { tier } = riskOf(root, config);
  const ceiling = Number(config.review.max_unreviewed_lines ?? 80);
  const factor = Math.max(1, Number(config.risk?.exploration_factor) || 1);
  const max = tier === 'critical' ? 0 : tier === 'exploration' ? Math.round(ceiling * factor) : ceiling;
  const rec = readJson(root, 'reviews.json', {})[branch];
  const unread = rec?.verdict === 'unread';
  if ((!rec || unread) && tier === 'exploration' && lines <= max) {
    return { allowed: true, branch, risk: tier, exploration: true, reason: `risk exploration: ${lines} line(s) on the branch, within ${max} (review.max_unreviewed_lines × risk.exploration_factor) — no review required`, branch_lines: lines };
  }
  if (!rec || unread) return { allowed: false, branch, risk: tier, ...(unread ? { review: rec } : {}), reason: `${unread ? UNREAD : ['no review recorded for this branch', reviewUnderWay(root, null)].filter(Boolean).join(' — ')}${tier === 'exploration' ? ` (risk exploration: ${lines} lines on the branch, beyond ${max})` : ''}`, branch_lines: lines };
  // Only what is pushed counts: a file the review read while untracked (a plan, a spec) and HEAD never
  // contained shows up as a full deletion between the reviewed tree and HEAD — it is not part of the push.
  // At critical, "covers HEAD" is evidence's strict count: a file deleted since, a binary change or a path
  // of pr.ignore counts too — the prompt must not claim a coverage the evidence would deny.
  const since = tier === 'critical' ? linesSince(root, rec.tree, rec.head) : changedLines(root, rec.tree, ref, config.pr.ignore, { onlyIn: ref });
  if (since === null) return { allowed: false, branch, reason: 'the reviewed tree cannot be found (history rewritten?)', review: rec };
  if (rec.verdict === 'blocked' && since === 0) {
    return { allowed: false, branch, reason: 'the last review returned ⛔ and nothing changed since', review: rec, unreviewed_lines: 0 };
  }
  if (since > max) {
    return { allowed: false, branch, risk: tier, reason: `${since} lines changed since the review (ceiling ${max}${tier === 'critical' ? ': risk critical, the review covers HEAD exactly' : tier === 'exploration' ? ', risk exploration' : ''})`, review: rec, unreviewed_lines: since };
  }
  const reviewed = `review ${rec.verdict} (${(rec.reviewers || []).join(', ') || rec.depth})`;
  if (tier === 'critical') return { allowed: true, confirm: true, branch, risk: tier, reason: `${reviewed}, covers HEAD; risk critical: the person confirms every push`, review: rec, unreviewed_lines: since };
  return { allowed: true, branch, risk: tier, reason: reviewed, review: rec, unreviewed_lines: since };
}

// In two steps: the first unreviewed push of a commit is stopped so Claude asks the user a
// question whose first choice is the review; only a second push of that same commit, within 30 min,
// reaches Claude Code's permission prompt — where the user confirms the push without a review. The
// offer is single use: a third push is stopped again.
export function pushOffer(root, branch, { take = false } = {}) {
  const head = git(root, ['rev-parse', 'HEAD'], { allowFail: true });
  const offers = readJson(root, 'push-offers.json', {});
  const o = offers[branch];
  const pending = Boolean(o && o.head === head && Date.now() - Date.parse(o.at) < OFFER_MAX_AGE_MS);
  if (take) {
    if (pending) delete offers[branch];
    else offers[branch] = { head, at: new Date().toISOString() };
    writeJson(root, 'push-offers.json', offers);
  }
  return pending;
}

export function askQuestion(res) {
  return (
    `[kaizen] ${res.branch}: ${res.reason}. Pushing without a review is the user's call.\n` +
    'Ask them now with AskUserQuestion (in their language), the review as the FIRST option:\n' +
    '  1. "Run the review (Recommended)" — /kaizen:review on the branch, fix the Critical and Required findings, then push;\n' +
    '  2. "Push without a review" — rerun the same push: Claude Code will ask them to confirm it.\n' +
    'Do not pick for them. Non-interactive or autonomous flow: nobody to ask, run the review.\n'
  );
}

export function reviewStatus(root) {
  const branch = currentBranch(root);
  return {
    branch,
    review: recordOf(root),
    push: checkPush(root),
  };
}
