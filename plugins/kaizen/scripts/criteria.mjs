// Kaizen — executable criteria (1.6.0): a success criterion of the spec, or an acceptance criterion of a
// task, may carry the command that checks it, on its own line right under it (contract.mjs VERIFY_LINE):
//
//   - A refund restores the stock
//     verify: `npm test -- refund.test.js`
//
// `kaizen criteria` lists them with their status, `--run` runs every `verify` (bounded: run-bounded.mjs)
// and records the results with the content they ran on (`criteria.json`, branch scope, protected by the
// review gate). `kaizen evidence` reads that record — it never runs a command. A status is:
//   no_verify  the criterion has no `verify`
//   not_run    no recorded run, the `verify` changed since, or the run's content is not HEAD's
//   pass/fail  the recorded run, on HEAD's content (a timeout is a fail)

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readAgentSkills, riskOf, specInEffect } from './agentskills.mjs';
import { contractOf } from './contract.mjs';
import { git, loadConfig, readState, runBounded, worktreeTree, writeState } from './lib.mjs';

export const CRITERIA_SCHEMA = 'kaizen.criteria/1';

const text = (root, rel) => {
  try {
    return readFileSync(join(root, rel), 'utf8');
  } catch {
    return null;
  }
};

// Lines changed between a recorded tree (what a review read, what the quality gate or the criteria ran on)
// and HEAD — stricter than the push gate's count: a binary change, an empty file or a mode change counts as
// 1, and a file deleted since counts too. Only a scratch file — in the recorded tree, but in none of HEAD,
// the commit the record was made on, or the commits since — is left out: it was never HEAD's content. When
// that commit is gone (amended, a fresh clone), nothing is left out: when in doubt, not covered. null when
// the tree itself is gone (history rewritten, garbage-collected).
export function linesSince(root, tree, thenHead) {
  if (!tree) return null;
  const out = git(root, ['diff', '--numstat', '-z', '--no-renames', tree, 'HEAD'], { allowFail: true });
  if (out === null) return null;
  const records = out.split('\0').filter(Boolean);
  if (!records.length) return 0;
  const list = (args) => (git(root, args, { allowFail: true }) || '').split('\0').filter(Boolean);
  const known = thenHead && git(root, ['cat-file', '-e', `${thenHead}^{commit}`], { allowFail: true }) !== null;
  const kept = known
    ? new Set([
        ...list(['ls-tree', '-r', '-z', '--name-only', 'HEAD']),
        ...list(['ls-tree', '-r', '-z', '--name-only', thenHead]),
        ...list(['log', '--no-renames', '--name-only', '--format=', '-z', `${thenHead}..HEAD`]),
      ])
    : null;
  let total = 0;
  for (const rec of records) {
    const [a, d, ...rest] = rec.split('\t');
    if (kept && !kept.has(rest.join('\t'))) continue;
    total += a === '-' ? 1 : Math.max(1, Number(a) + Number(d));
  }
  return total;
}

// `c` (a spec's) or `t` (a task's) + 8 hex digits of the criterion's text: stable when criteria move. A
// duplicate text gets `-2`, `-3`.
const hashOf = (s) => createHash('sha1').update(s).digest('hex').slice(0, 8);
function withIds(list, prefix) {
  const seen = {};
  return list.map((c) => {
    const id = `${prefix}${hashOf(c.text)}`;
    seen[id] = (seen[id] || 0) + 1;
    return { ...c, id: seen[id] > 1 ? `${id}-${seen[id]}` : id };
  });
}

// Every criterion, without status: the spec in effect's success criteria, then tasks/todo.md's acceptance
// criteria. { spec, tasks, risk, list: [{ id, source, task, text, verify }] }.
export function readCriteria(root, config = loadConfig(root), as = readAgentSkills(root)) {
  const spec = specInEffect(as);
  const specC = spec ? contractOf(spec, text(root, spec), config) : null;
  const tasksC = contractOf('tasks/todo.md', text(root, 'tasks/todo.md'), config);
  const shape = (source) => (c) => ({ id: c.id, source, task: source === 'tasks' ? c.task : null, text: c.text, verify: c.verify });
  return {
    spec,
    tasks: tasksC ? 'tasks/todo.md' : null,
    risk: riskOf(root, config, as),
    list: [...withIds(specC?.checks || [], 'c').map(shape('spec')), ...withIds(tasksC?.checks || [], 't').map(shape('tasks'))],
  };
}

// The status of each criterion from the recorded run (criteria.json), judged against HEAD's content —
// exactly: no scratch file is left out (thenHead null), since an untracked file may be what made a command
// pass; a file lying around untracked at the run means running it again once committed.
export function criteriaStatus(root, list, run = readState(root, 'criteria.json', null)) {
  const onHead = Boolean(run && git(root, ['rev-parse', '--verify', '--quiet', 'HEAD'], { allowFail: true }) && linesSince(root, run.tree, null) === 0);
  return list.map((c) => {
    if (!c.verify) return { ...c, status: 'no_verify' };
    const r = run?.results?.[c.id];
    if (!r || r.verify !== c.verify || !onHead) return { ...c, status: 'not_run' };
    return { ...c, status: r.status === 'pass' ? 'pass' : 'fail' };
  });
}

const tail = (s, n = 20) => String(s || '').replace(/\s+$/, '').split(/\r?\n/).slice(-n).join('\n');

// Runs every `verify`, one after the other from the root, each within gate.timeout_seconds, and records
// the results with the tree they ran on (taken before: a command that writes files does not move it).
export function runCriteria(root, config = loadConfig(root)) {
  const c = readCriteria(root, config);
  const timeoutMs = Math.max(1, Number(config.gate?.timeout_seconds) || 600) * 1000;
  const tree = worktreeTree(root);
  const head = git(root, ['rev-parse', 'HEAD'], { allowFail: true });
  const results = {};
  const outputs = {};
  for (const k of c.list.filter((x) => x.verify)) {
    const started = Date.now();
    const r = runBounded(k.verify, { cwd: root, timeoutMs });
    results[k.id] = { verify: k.verify, status: r.status === 0 && !r.timedOut ? 'pass' : 'fail', exit: r.timedOut ? 'timeout' : r.status, seconds: Math.round((Date.now() - started) / 100) / 10 };
    outputs[k.id] = tail(`${r.stdout}${r.stderr}`);
  }
  const run = { head, tree, at: new Date().toISOString(), results };
  writeState(root, 'criteria.json', run);
  // The statuses of this run, whatever HEAD is (the content may be uncommitted): the record says when.
  const list = c.list.map((k) => (k.verify ? { ...k, status: results[k.id].status, exit: results[k.id].exit, seconds: results[k.id].seconds, output: results[k.id].status === 'pass' ? undefined : outputs[k.id] } : { ...k, status: 'no_verify' }));
  return report(c, list, run);
}

export function criteriaReport(root, config = loadConfig(root)) {
  const c = readCriteria(root, config);
  const run = readState(root, 'criteria.json', null);
  return report(c, criteriaStatus(root, c.list, run), run);
}

function report(c, list, run) {
  return {
    schema: CRITERIA_SCHEMA,
    spec: c.spec,
    tasks: c.tasks,
    risk: c.risk.invalid ? null : c.risk.tier,
    criteria: list,
    run: run ? { at: run.at || null, head: run.head || null } : null,
  };
}

export function formatCriteria(r, { ran = false } = {}) {
  const mark = { pass: '✔', fail: '✘', not_run: '·', no_verify: '○' };
  const lines = [`Criteria — ${r.spec || 'no spec'}${r.tasks ? ` + ${r.tasks}` : ''} (risk ${r.risk ?? 'invalid: applied as critical'})${r.run && !ran ? `, last run ${r.run.at}` : ''}`];
  if (!r.criteria.length) lines.push('  none: no Success Criteria in the spec, no Acceptance criteria in tasks/todo.md');
  for (const k of r.criteria) {
    lines.push(`  ${mark[k.status]} ${k.id} ${k.source === 'tasks' ? `[task ${k.task ?? '?'}] ` : ''}${k.text.length > 100 ? `${k.text.slice(0, 97)}…` : k.text}`);
    if (k.verify) lines.push(`      verify: \`${k.verify}\` — ${k.status}${k.exit !== undefined && k.status === 'fail' ? ` (exit ${k.exit})` : ''}`);
    if (k.output) lines.push(k.output.split('\n').map((l) => `        ${l}`).join('\n'));
  }
  const missing = r.criteria.filter((k) => !k.verify).length;
  if (missing) lines.push(`  ${missing} criterion/criteria without verify: add \`  verify: \\\`<command>\\\`\` under the ones a command can check${r.risk === 'critical' ? ' (risk critical: required for evidence.ready)' : ''}`);
  return lines.join('\n');
}
