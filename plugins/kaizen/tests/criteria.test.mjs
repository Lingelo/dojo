// Executable criteria (1.6.0): a `verify:` line under a success or acceptance criterion, read by the
// frozen contract's reader, listed and run by `kaizen criteria`, reported by `kaizen evidence`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { PLUGIN, POST_EDIT, cleanup, cli, gitc, hook, personaReview, statePath, tempRepo, writeFiles } from './helpers.mjs';
import { contractChange, contractOf } from '../scripts/contract.mjs';

const CONTRACT_GATE = join(PLUGIN, 'scripts', 'contract-gate.mjs');
const OK = 'node -e "process.exit(0)"';
const KO = 'node -e "process.exit(3)"';
const SPEC = (risk = 'routine', a = OK, b = null) =>
  `# Spec: Shop\n\nRisk: ${risk}\n\n## Success Criteria\n- Totals are exact to the cent\n  verify: \`${a}\`\n- A refund restores the stock\n${b ? `  verify: \`${b}\`\n` : ''}- The receipt reads well\n`;
const TODO = '# Tasks\n\n## Task 1: totals\n\n**Acceptance criteria:**\n- [ ] Cents are kept\n  verify: `node -e "1"`\n- [x] Rounding is banker\'s\n\n## Task 2: refunds\n\n**Acceptance criteria:**\n- [ ] Stock restored\n';

test('the reader takes the verify line out of the criterion, under success and acceptance criteria', () => {
  const s = contractOf('SPEC.md', SPEC(), {});
  assert.deepEqual(s.items, ['Totals are exact to the cent', 'A refund restores the stock', 'The receipt reads well']);
  assert.deepEqual(s.checks.map((c) => c.verify), [OK, null, null]);
  const t = contractOf('tasks/todo.md', TODO, {});
  assert.deepEqual(t.checks.map((c) => [c.task, c.text, c.verify]), [[1, 'Cents are kept', 'node -e "1"'], [1, 'Rounding is banker\'s', null], [2, 'Stock restored', null]]);
  // A sub-bullet is a criterion, prose continuation stays text, a second verify line is text.
  const odd = contractOf('SPEC.md', '## Success Criteria\n- A\n  more about A\n  verify: `x`\n  verify: `y`\n  - B\n', {});
  assert.deepEqual(odd.checks.map((c) => [c.text, c.verify]), [['A more about A verify: `y`', 'x'], ['B', null]]);
});

test('frozen contract: a verify removed or changed is a change, one added is free', () => {
  assert.equal(contractChange('SPEC.md', SPEC(), SPEC('routine', OK, KO), {}), null, 'added');
  const changed = contractChange('SPEC.md', SPEC(), SPEC('routine', KO), {});
  assert.deepEqual(changed.removed, [`Totals are exact to the cent — verify: \`${OK}\``]);
  assert.deepEqual(changed.added, [`Totals are exact to the cent — verify: \`${KO}\``]);
  const gone = contractChange('SPEC.md', SPEC(), SPEC().replace(`  verify: \`${OK}\`\n`, ''), {});
  assert.deepEqual([gone.removed.length, gone.added], [1, []]);
  assert.ok(contractChange('tasks/todo.md', TODO, TODO.replace('  verify: `node -e "1"`\n', ''), {}), 'in a task too');
  assert.equal(contractChange('tasks/todo.md', TODO, TODO.replace('- [ ] Cents', '- [x] Cents'), {}), null, 'ticking stays free');
  // Through the hook.
  const dir = tempRepo({ '.kaizen/config.json': {}, 'SPEC.md': SPEC() });
  try {
    const edit = (from, to, session) => hook(CONTRACT_GATE, { cwd: dir, session_id: session, tool_name: 'Edit', tool_input: { file_path: join(dir, 'SPEC.md'), old_string: from, new_string: to } });
    assert.equal(edit(OK, 'true', 'S1').code, 2, 'changed: stopped');
    assert.equal(edit('- A refund restores the stock\n', `- A refund restores the stock\n  verify: \`${KO}\`\n`, 'S2').code, 0, 'added: free');
  } finally {
    cleanup(dir);
  }
});

// A Kaizen repo on a feature branch whose spec carries verify lines.
function repo(spec = SPEC(), extra = {}) {
  const dir = tempRepo({ '.kaizen/config.json': {}, 'SPEC.md': spec, 'tasks/todo.md': TODO, 'a.js': '1\n', ...extra });
  gitc(dir, ['checkout', '-q', '-b', 'feat/x']);
  writeFiles(dir, { 'a.js': '2\n' });
  gitc(dir, ['commit', '-qam', 'feat: x']);
  return dir;
}

test('kaizen criteria: ids, statuses, --run records the results with their tree, exit 1 on a failure, 2 on a usage error', () => {
  const dir = repo(SPEC('routine', OK, KO));
  try {
    let r = cli(dir, ['criteria', '--json']);
    assert.equal(r.code, 0);
    assert.equal(r.json.schema, 'kaizen.criteria/1');
    assert.deepEqual([r.json.spec, r.json.tasks, r.json.risk, r.json.run], ['SPEC.md', 'tasks/todo.md', 'routine', null]);
    assert.deepEqual(r.json.criteria.map((c) => [c.source, c.task, c.status]), [['spec', null, 'not_run'], ['spec', null, 'not_run'], ['spec', null, 'no_verify'], ['tasks', 1, 'not_run'], ['tasks', 1, 'no_verify'], ['tasks', 2, 'no_verify']]);
    const ids = r.json.criteria.map((c) => c.id);
    assert.match(ids[0], /^c[0-9a-f]{8}$/);
    assert.match(ids[3], /^t[0-9a-f]{8}$/);
    // Stable when criteria move.
    writeFiles(dir, { 'SPEC.md': SPEC('routine', OK, KO).replace('- The receipt reads well\n', '').replace('## Success Criteria\n', '## Success Criteria\n- The receipt reads well\n') });
    assert.equal(cli(dir, ['criteria', '--json']).json.criteria.find((c) => c.text === 'Totals are exact to the cent').id, ids[0]);
    gitc(dir, ['commit', '-qam', 'docs: order']);

    r = cli(dir, ['criteria', '--run', '--json']);
    assert.equal(r.code, 1, 'one verify fails');
    assert.deepEqual(r.json.criteria.filter((c) => c.verify).map((c) => [c.text, c.status, c.exit]), [['Totals are exact to the cent', 'pass', 0], ['A refund restores the stock', 'fail', 3], ['Cents are kept', 'pass', 0]]);
    const run = JSON.parse(readFileSync(statePath(dir, 'criteria.json'), 'utf8'));
    assert.match(run.tree, /^[0-9a-f]{40}$/);
    assert.equal(Object.keys(run.results).length, 3);
    // Read back without running.
    assert.deepEqual(cli(dir, ['criteria', '--json']).json.criteria.filter((c) => c.verify).map((c) => c.status), ['pass', 'fail', 'pass']);
    assert.match(cli(dir, ['criteria']).stdout, /✘ c[0-9a-f]{8} A refund restores the stock/);
    // A file untracked at the run (it may be what made a command pass) is not HEAD's content: not_run,
    // even once deleted (review of 1.6.0).
    writeFiles(dir, { 'helper.mjs': 'export {}\n' });
    cli(dir, ['criteria', '--run']);
    rmSync(join(dir, 'helper.mjs'));
    assert.deepEqual(cli(dir, ['criteria', '--json']).json.criteria.filter((c) => c.verify).map((c) => c.status), ['not_run', 'not_run', 'not_run']);
    // Usage errors.
    assert.equal(cli(dir, ['criteria', '--runn']).code, 2);
    assert.equal(cli(dir, ['criteria', 'run']).code, 2);
  } finally {
    cleanup(dir);
  }
});

test('a verify past gate.timeout_seconds fails, its process tree killed', () => {
  const dir = repo(SPEC('routine', 'node -e "setTimeout(() => {}, 20000)"'), { '.kaizen/config.json': { gate: { timeout_seconds: 1 } } });
  try {
    const started = Date.now();
    const r = cli(dir, ['criteria', '--run', '--json']);
    assert.equal(r.code, 1);
    assert.equal(r.json.criteria[0].exit, 'timeout');
    assert.ok(Date.now() - started < 15000, 'bounded');
  } finally {
    cleanup(dir);
  }
});

test('evidence: criteria from the recorded run on HEAD\'s content; at critical, ready needs every one in pass', () => {
  const dir = repo(SPEC('critical', OK, OK).replace('- The receipt reads well\n', ''));
  try {
    personaReview(dir);
    let r = cli(dir, ['evidence', '--json']);
    assert.deepEqual(r.json.spec, { path: 'SPEC.md', criteria_total: 2, criteria_with_verify: 2 });
    assert.deepEqual(r.json.criteria.map((c) => Object.keys(c)), [['id', 'text', 'verify', 'status'], ['id', 'text', 'verify', 'status']]);
    assert.deepEqual(r.json.criteria.map((c) => c.status), ['not_run', 'not_run'], 'never run by evidence');
    assert.equal(r.code, 3);
    assert.match(r.json.missing.join('\n'), /risk critical: 2 of 2 success criteria not proven \(0 without verify, 2 not run on HEAD, 0 failed\)/);

    assert.equal(cli(dir, ['criteria', '--run']).code, 0);
    r = cli(dir, ['evidence', '--json']);
    assert.deepEqual(r.json.criteria.map((c) => c.status), ['pass', 'pass']);
    assert.equal(r.code, 0, r.json.missing.join('\n'));

    // A commit since the run: not HEAD's content any more.
    writeFiles(dir, { 'a.js': '3\n' });
    gitc(dir, ['commit', '-qam', 'feat: more']);
    personaReview(dir);
    r = cli(dir, ['evidence', '--json']);
    assert.deepEqual(r.json.criteria.map((c) => c.status), ['not_run', 'not_run']);
    assert.equal(r.code, 3);

    // A criterion without verify at critical: never ready; at routine, criteria do not decide.
    writeFiles(dir, { 'SPEC.md': SPEC('critical', OK) });
    gitc(dir, ['commit', '-qam', 'docs: one more criterion']);
    personaReview(dir);
    cli(dir, ['criteria', '--run']);
    r = cli(dir, ['evidence', '--json']);
    assert.match(r.json.missing.join('\n'), /2 of 3 success criteria not proven \(2 without verify, 0 not run on HEAD, 0 failed\)/);
    writeFiles(dir, { 'SPEC.md': SPEC('routine', OK) });
    gitc(dir, ['commit', '-qam', 'docs: routine']);
    personaReview(dir);
    assert.equal(cli(dir, ['evidence', '--json']).code, 0);
  } finally {
    cleanup(dir);
  }
});

test('post-edit: writing the spec or the plan lists the criteria without verify, even when no learning matches; a hinted file below critical is reminded once', () => {
  const dir = tempRepo({ '.kaizen/config.json': {}, 'a.js': '1\n' });
  try {
    const edited = (file, session = 'S1') => hook(POST_EDIT, { cwd: dir, session_id: session, tool_name: 'Write', tool_input: { file_path: join(dir, file) } });
    writeFiles(dir, { 'SPEC.md': SPEC('critical') });
    let r = edited('SPEC.md');
    const ctx = r.json.hookSpecificOutput.additionalContext;
    assert.match(ctx, /2 criterion\/criteria with no verify command \(risk critical: required for evidence\.ready\)/);
    assert.match(ctx, /- A refund restores the stock\n- The receipt reads well/);
    assert.equal(edited('SPEC.md').stdout, '', 'once per version of the file');
    writeFiles(dir, { 'tasks/todo.md': TODO });
    r = edited('tasks/todo.md');
    assert.match(r.json.hookSpecificOutput.additionalContext, /\[task 2\] Stock restored/);
    // Every criterion with its verify: nothing to say.
    writeFiles(dir, { 'SPEC.md': SPEC('routine', OK, OK).replace('- The receipt reads well\n', '') });
    assert.equal(edited('SPEC.md').stdout, '');

    writeFiles(dir, { 'SPEC.md': SPEC('routine'), 'src/auth/login.js': 'x\n' });
    r = edited('src/auth/login.js');
    assert.match(r.json.hookSpecificOutput.additionalContext, /src\/auth\/login\.js looks security-sensitive \(risk\.hints\) while the risk is routine \(SPEC\.md\)/);
    assert.equal(edited('src/auth/login.js').stdout, '', 'once per session and file');
    assert.ok(edited('src/auth/login.js', 'S2').json, 'another session is told again');
    writeFiles(dir, { 'SPEC.md': SPEC('critical') });
    assert.equal(edited('src/auth/login.js', 'S3').stdout, '', 'critical: nothing to say');
  } finally {
    cleanup(dir);
  }
});

test('evidence at critical with no success criteria is not ready', () => {
  const dir = repo('# Spec: Shop\n\nRisk: critical\n\n## Objective\nSell.\n');
  try {
    personaReview(dir);
    const r = cli(dir, ['evidence', '--json']);
    assert.equal(r.code, 3);
    assert.match(r.json.missing.join('\n'), /SPEC\.md has no success criteria/);
  } finally {
    cleanup(dir);
  }
});
