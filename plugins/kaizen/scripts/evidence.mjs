// Kaizen — `kaizen evidence`: what Kaizen can prove about a branch, in one stable JSON a software factory
// reads before it accepts a pull request (`kaizen.evidence/1`, docs/reference/cli.md). Read-only, and only
// recorded facts: a field with no source is null, never guessed.
//
// `ready` = a review is recorded for the branch, it covers HEAD exactly (no line changed since, unlike the
// push gate's `review.max_unreviewed_lines` tolerance), nothing in it holds the branch (1.7.1, `reviewHolds`: a
// verdict Kaizen can read, no Critical nor Required finding, no changes asked), no newer review is under way,
// and — when the risk is `critical` (1.6.0) — every success criterion has a `verify` command that passed on
// HEAD's content (the last `kaizen criteria --run`, criteria.json).
// `missing` says, one sentence per condition, why it is not.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readAgentSkills, riskOf, specInEffect } from './agentskills.mjs';
import { contractOf } from './contract.mjs';
import { criteriaStatus, linesSince, readCriteria } from './criteria.mjs';
import { itemCosts, pricingOf, readLedger, workItem } from './ledger.mjs';
import { loadLearnings } from './learnings.mjs';
import { candidatesOf } from './learn.mjs';
import { readFriction } from './metrics.mjs';
import { currentBranch, reviewHolds, reviewUnderWay } from './review-state.mjs';
import { collectChanges, findWeakening } from './weakening.mjs';
import { defaultBranch, git, loadConfig, readState } from './lib.mjs';

export const EVIDENCE_SCHEMA = 'kaizen.evidence/1';

// The base to compare with: the one given, else the default branch's ref (origin's when it exists).
function baseRef(root, explicit) {
  if (explicit) return explicit;
  const def = defaultBranch(root);
  if (!def) return null;
  for (const ref of [`origin/${def}`, def]) if (git(root, ['rev-parse', '--verify', '--quiet', ref], { allowFail: true })) return ref;
  return null;
}

const text = (root, rel) => {
  try {
    return readFileSync(join(root, rel), 'utf8');
  } catch {
    return '';
  }
};

export function evidence(root, { base: explicit = null } = {}) {
  const config = loadConfig(root);
  const branch = currentBranch(root);
  const head = git(root, ['rev-parse', 'HEAD'], { allowFail: true });
  const base = baseRef(root, explicit);
  const mergeBase = base ? git(root, ['merge-base', base, 'HEAD'], { allowFail: true }) : null;
  const missing = [];

  // Spec: its success criteria, read as the frozen contract reads them, each with its `verify` and the status
  // of the last recorded `kaizen criteria --run` on HEAD's content (criteria.mjs). Never run here.
  const as = readAgentSkills(root);
  const specPath = specInEffect(as);
  const specContract = specPath ? contractOf(specPath, text(root, specPath), config) : null;
  const criteria = criteriaStatus(root, readCriteria(root, config, as).list.filter((c) => c.source === 'spec')).map(({ id, text: t, verify, status }) => ({ id, text: t, verify, status }));
  const spec = { path: specPath, criteria_total: specContract ? specContract.items.length : 0, criteria_with_verify: criteria.filter((c) => c.verify).length };
  // The tier in effect (spec's `Risk:` line, else risk.default). An invalid line: null here, never mapped to
  // a tier, and not ready — the gates apply it as critical.
  const rk = riskOf(root, config, as);
  const risk = rk.invalid ? null : rk.tier;
  if (rk.invalid) missing.push(`${rk.spec}: Risk "${rk.invalid}" is not a tier (exploration, routine, critical) — the gates apply critical; write the tier the change is`);

  // Review: the branch's record (review hooks), compared line for line with HEAD.
  const rec = branch ? readState(root, 'reviews.json', {})[branch] || null : null;
  let headReviewed = false;
  if (rec && head) {
    const since = linesSince(root, rec.tree, rec.head);
    headReviewed = since === 0;
    if (since === null) missing.push(`the reviewed tree (${String(rec.tree).slice(0, 7)}) cannot be found: history rewritten since the review? Run /kaizen:review again`);
    else if (since > 0) missing.push(`${since} line(s) changed since the review (reviewed ${String(rec.head || '').slice(0, 7)}, HEAD ${head.slice(0, 7)}): run /kaizen:review again`);
  }
  if (!branch) missing.push('detached HEAD: no branch, so no review can be recorded — check out a branch');
  else if (!rec) missing.push(`no review recorded for ${branch}: run /kaizen:review (or the kaizen:code-reviewer persona) before the PR`);
  const holds = reviewHolds(rec);
  if (holds) missing.push(holds);
  // A review started in this checkout and not over: its verdict may contradict the record.
  const underWay = branch ? reviewUnderWay(root, rec) : null;
  if (underWay) missing.push(underWay);
  const review = { recorded: Boolean(rec), head_reviewed: headReviewed, sha: rec?.head || null, at: rec?.at || null, model: rec?.model ?? null, findings: rec?.findings ? (Number(rec.findings.critical) || 0) + (Number(rec.findings.required) || 0) : null };
  // findings: the Critical and Required findings the review hook counted (findingsOf, 1.7.0); null for a review recorded before.

  // Risk critical: every success criterion proven by its command on HEAD's content — and at least one.
  if (rk.tier === 'critical') {
    const count = (s) => criteria.filter((c) => c.status === s).length;
    const unproven = criteria.filter((c) => c.status !== 'pass').length + Math.max(0, spec.criteria_total - criteria.length);
    if (!spec.criteria_total) missing.push(`risk critical: ${specPath ? `${specPath} has no success criteria` : 'no spec'} — a critical change is proven by its criteria`);
    else if (unproven) missing.push(`risk critical: ${unproven} of ${spec.criteria_total} success criteria not proven (${count('no_verify')} without verify, ${count('not_run')} not run on HEAD, ${count('fail')} failed) — add the verify lines, then \`kaizen criteria --run\``);
  }

  // Quality gate: the gate on now with blocks is red; else its last recorded result on the branch — if it
  // ran on HEAD's content. A result from before the last commits (or from an older branch of the same name)
  // says nothing about HEAD: `unknown`.
  const gate = readState(root, 'gate.json', null);
  const q = readState(root, 'quality.json', null);
  const onHead = q && head && linesSince(root, q.tree, q.head) === 0;
  const quality_gate = gate?.active && gate.blocks
    ? { last: 'red', blocks: gate.blocks }
    : { last: onHead && ['green', 'red'].includes(q.last) ? q.last : 'unknown', blocks: Number(q?.blocks) || 0 };

  // Weakening: the same heuristics as the commit hook and `weakening scan --base`.
  let weakening = { findings: null };
  if (mergeBase) {
    try {
      weakening = { findings: findWeakening(collectChanges(root, { base: mergeBase }), config).length };
    } catch {}
  }

  // Friction: the events logged with this branch (every event carries it since 1.5.0).
  const events = branch ? readFriction(root).filter((e) => e.branch === branch) : [];
  const by_kind = {};
  for (const e of events) by_kind[`${e.gate}.${e.kind}`] = (by_kind[`${e.gate}.${e.kind}`] || 0) + 1;

  // Cost: the branch's work item in the ledger, at list prices ($) — null in the deprecated relative units.
  const item = workItem(root).item;
  const pricing = pricingOf(config);
  const dollars = pricing.unit === '$';
  const it = item !== 'unattributed' ? itemCosts(readLedger(root).filter((e) => e.item === item), pricing)[0] : null;
  const by_model = {};
  for (const [m, tokens] of Object.entries(it?.models || {})) by_model[m] = { tokens, usd: dollars ? it.cost_by_model[m] ?? null : null };
  const cost = item === 'unattributed' ? { usd: null, tokens: null, by_model: {} } : { usd: dollars ? it?.cost ?? 0 : null, tokens: it?.tokens ?? 0, by_model };

  // Learnings cited: their path written in the spec, the plan, the tasks or a commit message of the branch.
  const written = [specPath && text(root, specPath), text(root, 'tasks/plan.md'), text(root, 'tasks/todo.md'), mergeBase ? git(root, ['log', '--format=%B', `${mergeBase}..HEAD`], { allowFail: true }) : ''].filter(Boolean).join('\n');
  let cited = [];
  try {
    cited = loadLearnings(root).map((l) => l.rel).filter((p) => written.includes(p)).sort();
  } catch {}

  // Learning candidates (1.7.0): the branch's pending ones (`kaizen learn suggest`) and the inbox reports naming
  // it. Information for the factory, never a condition of `ready`. null when they cannot be read.
  let candidates = null;
  try {
    candidates = candidatesOf(root, branch);
  } catch {}

  return {
    schema: EVIDENCE_SCHEMA,
    repo: root,
    branch,
    head,
    base,
    risk,
    spec,
    criteria,
    review,
    quality_gate,
    weakening,
    friction: { events: events.length, by_kind },
    cost,
    learnings: { cited, candidates },
    ready: missing.length === 0,
    missing,
  };
}

export function formatEvidence(e) {
  const yes = (b) => (b ? '✔' : '✘');
  const lines = [`Kaizen evidence — ${e.branch || 'detached HEAD'} @ ${e.head ? e.head.slice(0, 7) : '?'} (base ${e.base || 'unknown'}): ${e.ready ? 'ready' : 'not ready'}`];
  lines.push(`  ${yes(e.review.recorded && e.review.head_reviewed)} review: ${e.review.recorded ? `recorded ${e.review.at}${e.review.model ? ` (${e.review.model})` : ''}, ${e.review.head_reviewed ? 'covers HEAD' : 'does not cover HEAD'}` : 'none'}`);
  const passed = e.criteria.filter((c) => c.status === 'pass').length;
  lines.push(`  · risk: ${e.risk ?? 'invalid (applied as critical)'} · spec: ${e.spec.path ? `${e.spec.path} (${e.spec.criteria_total} criteria, ${e.spec.criteria_with_verify} with verify, ${passed} passing on HEAD)` : 'none'}`);
  lines.push(`  · quality gate: ${e.quality_gate.last}${e.quality_gate.blocks ? ` (${e.quality_gate.blocks} block(s))` : ''} · weakening: ${e.weakening.findings ?? 'not analysed'} finding(s) · friction: ${e.friction.events} event(s)`);
  lines.push(`  · cost: ${e.cost.usd === null ? 'n/a' : `$${e.cost.usd}`} (${e.cost.tokens ?? 'n/a'} tokens) · learnings cited: ${e.learnings.cited.length ? e.learnings.cited.join(', ') : 'none'}${e.learnings.candidates ? ` · ${e.learnings.candidates} learning candidate(s) (kaizen learn suggest)` : ''}`);
  for (const m of e.missing) lines.push(`  ✘ ${m}`);
  return lines.join('\n');
}
