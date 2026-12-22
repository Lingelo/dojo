// Kaizen — review state per branch, read by the PreToolUse hook that guards `git push`.
//
// The review itself is agent-skills': its five-axis skill (`/review` loads `code-review-and-quality`
// through the Skill tool) or its `code-reviewer` persona (`/ship` launches it as a subagent). Kaizen never
// asks the agent to declare a review: the hooks see the skill or the persona run, read the verdict it
// wrote (`Verdict: APPROVE | REQUEST CHANGES`, a non-empty **Critical** section) and record the tree it
// reviewed. At push time, that tree is compared to HEAD: beyond `review.max_unreviewed_lines` lines
// changed since, the push waits for a new review.
//
// Skipping the review is the user's call: the push is stopped once so Claude asks them, the review
// first; pushing again reaches Claude Code's own permission prompt, which Claude cannot answer.
//
// Accepted limit: these gates stop forgetfulness and drift, not an agent set on bypassing them (the
// PreToolUse hook does refuse direct writes to these state files).

import { riskOf } from './agentskills.mjs';
import { linesSince } from './criteria.mjs';
import { changedLines, defaultBranch, diffBase, git, loadConfig, logFriction, readState, worktreeTree, writeState } from './lib.mjs';

export const VERDICTS = ['ready', 'concerns', 'blocked'];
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

function snapshot(root, branch) {
  return { branch, head: git(root, ['rev-parse', 'HEAD']), tree: worktreeTree(root) };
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

// French too (1.7.0): a review written in the user's language says "Aucun." — read as a Critical finding, it
// blocked the push (found by the reviewer evaluation, evals/reviewer/).
const NONE_WORDS = /^(none|n\/a|nothing|—|-|0|no (critical )?(issues?|findings?)|aucun(e)?|rien|néant|neant|sans objet|pas de (problème|probleme|point)s?( bloquants?)?)(\s+(found|identified|noted|so far|trouvée?s?|relevée?s?|identifiée?s?|à signaler))?\s*\.?$/i;
// "None — nothing blocks the merge.": a none-word, then an explanation — unless the explanation takes it back.
const NONE_EXPLAINED = /^(none|nothing|no (critical )?(issues?|findings?)|aucun(e)?|rien|néant|neant|sans objet)(\s+(found|identified|noted|so far|trouvée?s?|relevée?s?|identifiée?s?))?\s*[—–:,;(-]\s*(?!.*\b(but|however|except|although|though|yet|mais|sauf|cependant|toutefois|hormis|sinon)\b)/i;
const NONE = { test: (s) => NONE_WORDS.test(s) || NONE_EXPLAINED.test(s) };
// The verdict of an agent-skills review, from its text: a Critical finding blocks (same as a ⛔ review),
// "REQUEST CHANGES" asks for changes, anything else approves.
export function verdictOf(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  let inCritical = false;
  for (const raw of lines) {
    const line = raw.trim();
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (heading) {
      inCritical = /^critical\b/i.test(heading[1].replace(/\*/g, ''));
      continue;
    }
    const label = /^(?:[-*]\s+)?\**critical\**\s*[:—–]\s*\**\s*(.*)$/i.exec(line);
    if (label && label[1] && !NONE.test(label[1].replace(/\*/g, '').trim())) return 'blocked';
    if (inCritical) {
      const item = /^(?:[-*]|\d+[.)])\s+(.*)$/.exec(line);
      if (item && !NONE.test(item[1].replace(/[*_`]/g, '').trim())) return 'blocked';
    }
  }
  // The findings' reader decides too (1.7.0): a Critical finding it counts — a numbered list, a `[Critical]`
  // label — never leaves the branch `ready` beside `findings.critical > 0`.
  if (findingsOf(text).critical > 0) return 'blocked';
  const t = lines.join('\n');
  if (/verdict\**\s*:?\**\s*(request changes|changes requested)/i.test(t) || /\[x\]\s*\**request changes/i.test(t)) return 'concerns';
  return 'ready';
}

// The findings of an agent-skills review, by severity (1.7.0): its template's sections (`### Critical Issues`,
// `### Required Changes`, `### Optional`, `### Nits`) and its labelled lines (`**Critical** — …`, `- Required:
// …`). Top-level list items only (a sub-bullet details its finding); "None" and the like are not findings.
// One reader for the review hook (friction, reviews.json), `kaizen evidence` and the reviewer evaluation.
export const SEVERITIES = ['critical', 'required', 'optional', 'nit'];
const SECTION = [
  [/^critical\b/i, 'critical'],
  [/^(required|important|must[- ]fix)\b/i, 'required'],
  [/^(optional|suggestions?)\b/i, 'optional'],
  [/^nits?\b/i, 'nit'],
];
const LABEL = /^(?:[-*]\s+)?\**\[?(critical|required|optional|nits?)\]?\**\s*[:—–]\s*\**\s*(.*)$/i;
export function findingsOf(text) {
  const out = { critical: 0, required: 0, optional: 0, nit: 0, items: [] };
  let section = null;
  const add = (severity, raw) => {
    const t = raw.replace(/\*\*/g, '').trim();
    if (!t || NONE.test(t.replace(/[*_`]/g, '').trim())) return;
    out[severity]++;
    out.items.push({ severity, text: t });
  };
  for (const raw of String(text || '').replace(/\r/g, '').split('\n')) {
    const line = raw.trim();
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (heading) {
      const h = heading[1].replace(/[*_]/g, '').trim();
      section = SECTION.find(([re]) => re.test(h))?.[1] || null;
      continue;
    }
    const label = LABEL.exec(line);
    if (label && label[2]) {
      add(label[1].toLowerCase().replace(/s$/, ''), label[2]);
      continue;
    }
    const item = /^ ?(?:[-*]|\d+[.)])\s+(.*)$/.exec(raw);
    if (section && item) add(section, item[1]);
  }
  return out;
}
const counts = (f) => (f ? Object.fromEntries(SEVERITIES.map((s) => [s, f[s] || 0])) : null);

// The Skill tool returns before the review is written: the PostToolUse hook leaves a mark, the Stop hook
// reads the turn's final text and records the review (takePendingReview).
export function markPendingReview(root, { session = null, source }) {
  writeJson(root, 'review-pending.json', { session, source, branch: currentBranch(root), at: new Date().toISOString() });
}

export function takePendingReview(root, session) {
  const p = readJson(root, 'review-pending.json', null);
  if (!p || (p.session && session && p.session !== session) || Date.now() - Date.parse(p.at) > PENDING_MAX_AGE_MS) return null;
  writeJson(root, 'review-pending.json', null);
  return p;
}

// Records the reviewed tree of the current branch.
// `model`: the model the hook saw run the review (null when it could not see one).
// `findings`: findingsOf's result (1.7.0) — the counts kept with the review, the Critical and Required
// titles logged with the event: friction.jsonl is the reviews' history (`kaizen learn suggest` compares a
// review with the next one on the branch), reviews.json only the last one.
export function recordReview(root, { verdict, source, session = null, model = null, findings = null }) {
  const branch = currentBranch(root);
  if (!branch) return null;
  if (!VERDICTS.includes(verdict)) throw new Error(`verdict expected: ${VERDICTS.join(' | ')}`);
  const state = readJson(root, 'reviews.json', {});
  const entry = { ...snapshot(root, branch), verdict, depth: 'agent-skills', reviewers: [source], model, session, findings: counts(findings), at: new Date().toISOString() };
  state[branch] = entry;
  writeJson(root, 'reviews.json', state);
  const titles = findings ? findings.items.filter((i) => i.severity === 'critical' || i.severity === 'required').slice(0, 10).map((i) => `${i.severity}: ${i.text.slice(0, 160)}`) : [];
  logFriction(root, { gate: 'push', kind: 'review_recorded', depth: entry.depth, verdict, branch, head: entry.head, ...(findings ? { findings: entry.findings, titles } : {}) });
  return entry;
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
  if (!rec && tier === 'exploration' && lines <= max) {
    return { allowed: true, branch, risk: tier, exploration: true, reason: `risk exploration: ${lines} line(s) on the branch, within ${max} (review.max_unreviewed_lines × risk.exploration_factor) — no review required`, branch_lines: lines };
  }
  if (!rec) return { allowed: false, branch, risk: tier, reason: `no review recorded for this branch${tier === 'exploration' ? ` (risk exploration: ${lines} lines on the branch, beyond ${max})` : ''}`, branch_lines: lines };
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
    review: branch ? readJson(root, 'reviews.json', {})[branch] || null : null,
    push: checkPush(root),
  };
}
