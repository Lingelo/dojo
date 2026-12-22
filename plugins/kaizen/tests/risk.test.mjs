// Risk tiers (1.6.0): `Risk: exploration | routine | critical` in the spec in effect, read by one resolver
// (agentskills.mjs riskOf) and applied by the push gate, the frozen contract, no-weakening, status and
// metrics. No tier loosens the safety gates.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PLUGIN, REVIEW_GATE, REVIEW_HOOKS, cleanup, cli, gitc, hook, personaReview, tempRepo, writeFiles, statePath } from './helpers.mjs';
import { readRisk, riskOf } from '../scripts/agentskills.mjs';
import { loadConfig, logFriction, mergeConfig } from '../scripts/lib.mjs';
import { configLoosening } from '../scripts/contract.mjs';
import { findWeakening } from '../scripts/weakening.mjs';
import { join } from 'node:path';

const CONTRACT_GATE = join(PLUGIN, 'scripts', 'contract-gate.mjs');

const spec = (risk, criteria = '- Totals are exact to the cent\n') => `# Spec: Shop\n${risk === undefined ? '' : `\n${risk}\n`}\n## Objective\nSell.\n\n## Success Criteria\n${criteria}`;

test('readRisk: the header line, bold or in a frontmatter; a later section never counts', () => {
  assert.deepEqual(readRisk(spec('Risk: critical')), { declared: 'critical', invalid: null });
  assert.deepEqual(readRisk(spec('**Risk:** Exploration (a prototype)')), { declared: 'exploration', invalid: null });
  assert.deepEqual(readRisk('---\nrisk: routine\n---\n# Spec\n'), { declared: 'routine', invalid: null });
  assert.deepEqual(readRisk(spec(undefined)), { declared: null, invalid: null });
  assert.deepEqual(readRisk(`${spec(undefined)}\n## Risks\nRisk: critical\n`), { declared: null, invalid: null }, 'not the header');
  assert.deepEqual(readRisk(spec('Risk: high')), { declared: null, invalid: 'high' });
  assert.deepEqual(readRisk(null), { declared: null, invalid: null });
});

test('riskOf: the spec in effect, risk.default otherwise; an invalid tier is applied as critical', () => {
  const dir = tempRepo({ '.kaizen/config.json': {}, 'SPEC.md': spec('Risk: critical') });
  try {
    const config = () => loadConfig(dir);
    assert.equal(riskOf(dir, config()).tier, 'critical');
    // An active delta spec named by the plan is the spec in effect, with its own tier (no inheritance).
    writeFiles(dir, { 'SPEC-cart.md': '# Spec Delta: Cart\n\nStatus: active\n\n## Success Criteria\n- x\n', 'tasks/plan.md': '# Plan\n\nSource spec: SPEC-cart.md\n' });
    assert.deepEqual(riskOf(dir, config()), { tier: 'routine', declared: null, invalid: null, spec: 'SPEC-cart.md', default: 'routine' });
    writeFiles(dir, { '.kaizen/config.json': { risk: { default: 'exploration' } } });
    assert.equal(riskOf(dir, config()).tier, 'exploration');
    writeFiles(dir, { '.kaizen/config.json': { risk: { default: 'loose' } } });
    assert.equal(riskOf(dir, config()).tier, 'routine', 'an invalid default falls back to routine');
    writeFiles(dir, { 'SPEC-cart.md': '# Spec Delta: Cart\n\nStatus: active\nRisk: high\n' });
    assert.deepEqual(riskOf(dir, config()), { tier: 'critical', declared: null, invalid: 'high', spec: 'SPEC-cart.md', default: 'routine' });
  } finally {
    cleanup(dir);
  }
});

test('no spec at all: risk.default', () => {
  const dir = tempRepo({ '.kaizen/config.json': {}, 'a.js': '1\n' });
  try {
    assert.deepEqual(riskOf(dir, loadConfig(dir)), { tier: 'routine', declared: null, invalid: null, spec: null, default: 'routine' });
  } finally {
    cleanup(dir);
  }
});

test('every friction event carries the tier in effect when it was logged', () => {
  const dir = tempRepo({ '.kaizen/config.json': {}, 'SPEC.md': spec('Risk: critical') });
  try {
    logFriction(dir, { gate: 'push', kind: 'asked' });
    writeFiles(dir, { 'SPEC.md': spec(undefined) });
    logFriction(dir, { gate: 'push', kind: 'asked' });
    const events = readFileSync(statePath(dir, 'friction.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(events.map((e) => e.risk), ['critical', 'routine']);
  } finally {
    cleanup(dir);
  }
});

// A feature branch of `lines` lines over main, under a spec of the given tier.
function branchOf(tier, lines, extra = {}) {
  const dir = tempRepo({ '.kaizen/config.json': {}, 'SPEC.md': spec(tier ? `Risk: ${tier}` : undefined), 'a.js': '0\n', ...extra });
  gitc(dir, ['checkout', '-q', '-b', 'feat/x']);
  writeFiles(dir, { 'a.js': `${Array.from({ length: lines }, (_, i) => i + 1).join('\n')}\n` });
  gitc(dir, ['commit', '-qam', 'feat: x']);
  return dir;
}
const push = (dir, extra = {}) => hook(REVIEW_GATE, { cwd: dir, session_id: 'S1', tool_name: 'Bash', tool_input: { command: 'git push -u origin feat/x' }, ...extra });
const asks = (r) => r.code === 0 && r.json?.hookSpecificOutput?.permissionDecision === 'ask';
const events = (dir) => {
  try {
    return readFileSync(statePath(dir, 'friction.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  } catch {
    return [];
  }
};

test('exploration: an unreviewed push within max_unreviewed_lines × exploration_factor goes out, beyond it is stopped', () => {
  // 80 × 5 = 400 lines by default; the deleted line `0` counts too.
  const small = branchOf('exploration', 300);
  const big = branchOf('exploration', 450);
  try {
    let r = push(small);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, '', 'let through, no prompt');
    assert.deepEqual(events(small).map((e) => [e.kind, e.risk]), [['exploration_unreviewed', 'exploration']]);
    assert.match(cli(small, ['review', 'check']).json.reason, /risk exploration: 301 line\(s\).*within 400/);
    assert.equal(cli(small, ['metrics', '--no-github']).json.friction.push.exploration_unreviewed, 1);
    r = push(big);
    assert.equal(r.code, 2, 'beyond the ceiling: stopped as today');
    assert.match(r.stderr, /no review recorded.*risk exploration: 451 lines on the branch, beyond 400/);
    // The factor is configurable.
    writeFiles(big, { '.kaizen/config.json': { risk: { exploration_factor: 10 } } });
    assert.equal(push(big).code, 0);
    // routine: unchanged.
    writeFiles(small, { 'SPEC.md': spec('Risk: routine') });
    assert.equal(push(small).code, 2);
  } finally {
    cleanup(small);
    cleanup(big);
  }
});

test('critical: reviewed and covering HEAD, every push still asks the person; bypass refused; one line after the review stops it', () => {
  const dir = branchOf('critical', 3);
  try {
    assert.equal(push(dir).code, 2, 'unreviewed: stopped once as today');
    personaReview(dir);
    let r = push(dir);
    assert.ok(asks(r), r.stdout + r.stderr);
    assert.match(r.json.hookSpecificOutput.permissionDecisionReason, /risk critical: the person confirms every push/);
    assert.ok(asks(push(dir)), 'every time, not once');
    assert.equal(push(dir, { permission_mode: 'bypassPermissions' }).code, 2, 'nobody to ask: refused');
    assert.ok(events(dir).some((e) => e.kind === 'critical_confirm' && e.risk === 'critical'));
    const pushed = cli(dir, ['metrics', '--no-github']).json.friction.push;
    assert.equal(pushed.critical_confirm, 2, 'metrics counts each confirmation asked');
    assert.equal(pushed.critical_refused, 1, 'bypass mode: refused, not asked');
    writeFiles(dir, { 'a.js': '1\n2\n3\n4\n' });
    gitc(dir, ['commit', '-qam', 'feat: one more']);
    r = push(dir);
    assert.equal(r.code, 2);
    assert.match(r.stderr, /1 lines changed since the review \(ceiling 0: risk critical/);
  } finally {
    cleanup(dir);
  }
});

test('critical: a file deleted after the review is a change — the push gate counts as evidence does', () => {
  const dir = branchOf('critical', 3, { 'src/guard.js': 'check()\n' });
  try {
    personaReview(dir);
    assert.ok(asks(push(dir)), 'reviewed: the person confirms');
    gitc(dir, ['rm', '-q', 'src/guard.js'], ['commit', '-qm', 'chore: drop the guard']);
    const r = push(dir);
    assert.equal(r.code, 2, r.stdout);
    assert.match(r.stderr, /1 lines changed since the review \(ceiling 0: risk critical/);
  } finally {
    cleanup(dir);
  }
});

test('the doubt and security practices are recorded per branch when they run; their state is refused to Claude', () => {
  const dir = branchOf('critical', 3);
  try {
    const run = (tool_name, tool_input) => hook(REVIEW_HOOKS, { cwd: dir, session_id: 'S1', tool_name, tool_input, tool_response: 'done' }, ['--evidence']);
    run('Skill', { skill: 'kaizen:doubt-driven-development' });
    let p = JSON.parse(readFileSync(statePath(dir, 'practices.json'), 'utf8'));
    assert.deepEqual(Object.keys(p), ['doubt']);
    assert.equal(p.doubt.source, 'kaizen:doubt-driven-development');
    run('Agent', { subagent_type: 'kaizen:security-auditor', prompt: 'audit' });
    run('Skill', { skill: 'kaizen:incremental-implementation' });
    p = JSON.parse(readFileSync(statePath(dir, 'practices.json'), 'utf8'));
    assert.deepEqual(Object.keys(p).sort(), ['doubt', 'security']);
    for (const name of ['practices.json', 'criteria.json']) {
      const w = hook(REVIEW_GATE, { cwd: dir, tool_name: 'Write', tool_input: { file_path: statePath(dir, name), content: '{}' } });
      assert.equal(w.code, 2, `${name}: Write refused`);
      const b = hook(REVIEW_GATE, { cwd: dir, tool_name: 'Bash', tool_input: { command: `echo '{}' > '${statePath(dir, name)}'` } });
      assert.equal(b.code, 2, `${name}: redirection refused`);
    }
  } finally {
    cleanup(dir);
  }
});

test('frozen contract: changing a spec\'s tier while building is stopped once, raised or lowered; stating the default is free', () => {
  const dir = tempRepo({ '.kaizen/config.json': {}, 'SPEC.md': spec('Risk: routine') });
  try {
    const edit = (from, to, session = 'S1') => hook(CONTRACT_GATE, { cwd: dir, session_id: session, tool_name: 'Edit', tool_input: { file_path: join(dir, 'SPEC.md'), old_string: from, new_string: to } });
    let r = edit('Risk: routine', 'Risk: exploration');
    assert.equal(r.code, 2);
    assert.match(r.stderr, /- "Risk: routine"[\s\S]*\+ "Risk: exploration"/);
    assert.ok(asks(edit('Risk: routine', 'Risk: exploration')), 'the same change retried reaches the person');
    assert.equal(edit('Risk: routine', 'Risk: critical', 'S2').code, 2, 'raising is a change of the contract too');
    assert.equal(edit('Risk: routine', 'Risk: routine (stated)', 'S3').code, 0, 'same tier: free');
    writeFiles(dir, { 'SPEC.md': spec(undefined) });
    assert.equal(edit('# Spec: Shop\n', '# Spec: Shop\n\nRisk: routine\n', 'S4').code, 0, 'the default stated: no change');
    assert.equal(edit('# Spec: Shop\n', '# Spec: Shop\n\nRisk: critical\n', 'S5').code, 2);
  } finally {
    cleanup(dir);
  }
});

test('no-weakening: risk_lowered when a tier is lowered, its line removed (default lower) or a lower one added; a new spec lowers nothing', () => {
  const config = loadConfig(null);
  const file = (removed, added, status = 'modified') => [{ path: 'SPEC-cart.md', oldPath: 'SPEC-cart.md', status, removed: removed.map((text) => ({ line: 3, text })), added: added.map((text) => ({ line: 3, text })) }];
  const kinds = (files, c = config) => findWeakening(files, c).map((f) => `${f.kind}: ${f.detail}`);
  assert.deepEqual(kinds(file(['Risk: critical'], ['Risk: routine'])), ['risk_lowered: Risk critical → routine']);
  assert.deepEqual(kinds(file(['**Risk:** critical'], [])), ['risk_lowered: Risk critical → routine (line removed: risk.default)']);
  assert.deepEqual(kinds(file([], ['Risk: exploration'])), ['risk_lowered: Risk routine → exploration']);
  assert.deepEqual(kinds(file(['Risk: routine'], ['Risk: critical'])), [], 'raising is no weakening');
  assert.deepEqual(kinds(file([], ['Risk: exploration'], 'added')), [], 'a new spec declares its tier');
  assert.deepEqual(kinds(file(['Risk: exploration'], [])), [], 'removed, the default is higher');
  assert.deepEqual(kinds(file(['Risk: critical'], ['Risk: high'])), [], 'an invalid value is applied as critical');
  assert.deepEqual(kinds(file(['Risk: high'], ['Risk: routine'])), ['risk_lowered: Risk critical → routine'], 'from an invalid value: from critical');
  // The CLI scan (CI) sees it in a commit.
  const dir = tempRepo({ '.kaizen/config.json': {}, 'SPEC.md': spec('Risk: critical') });
  try {
    gitc(dir, ['checkout', '-q', '-b', 'feat/x']);
    writeFiles(dir, { 'SPEC.md': spec('Risk: exploration') });
    gitc(dir, ['commit', '-qam', 'docs: tier']);
    const r = cli(dir, ['weakening', 'scan', '--base', 'main', '--json']);
    assert.equal(r.code, 1);
    assert.deepEqual(r.json.findings.map((f) => f.kind), ['risk_lowered']);
    // With both sides readable, the header decides (review of 1.6.0): a body line saying "Risk:" is no
    // tier, and a heading pushed above the tier line takes it out of the header.
    gitc(dir, ['reset', '-q', '--hard', 'main']);
    writeFiles(dir, { 'SPEC.md': `${spec('Risk: critical')}\n## Risks\n- **Risk:** the cache may be stale\n` });
    gitc(dir, ['commit', '-qam', 'docs: a risk']);
    writeFiles(dir, { 'SPEC.md': `${spec('Risk: critical')}\n## Risks\nRisk: exploration notes\n` });
    assert.deepEqual(cli(dir, ['weakening', 'scan', '--json']).json.findings, [], 'body lines changed: no tier moved');
    writeFiles(dir, { 'SPEC.md': spec('Risk: critical').replace('# Spec: Shop\n', '# Spec: Shop\n\n## Intro\n') });
    const moved = cli(dir, ['weakening', 'scan', '--json']).json.findings;
    assert.deepEqual(moved.map((f) => `${f.kind}: ${f.detail}`), ['risk_lowered: Risk critical → routine (no tier in the header: risk.default)']);
    // The tier in effect, not one file's line (second review of 1.6.0): a new active delta spec, a Status flipped.
    gitc(dir, ['checkout', '-q', '--', 'SPEC.md']);
    writeFiles(dir, { 'SPEC-x.md': '# Spec Delta: X\n\nStatus: active\nRisk: exploration\n' });
    const lowered = (args = []) => cli(dir, ['weakening', 'scan', '--json', ...args]).json.findings.map((f) => `${f.file}: ${f.detail}`);
    assert.deepEqual(lowered(), ['SPEC-x.md: Risk in effect critical (SPEC.md) → exploration (SPEC-x.md)']);
    writeFiles(dir, { 'SPEC-x.md': '# Spec Delta: X\n\nStatus: active\nRisk: critical\n', 'SPEC.md': spec(undefined) });
    gitc(dir, ['add', '-A'], ['commit', '-qm', 'docs: x']);
    writeFiles(dir, { 'SPEC-x.md': '# Spec Delta: X\n\nStatus: implemented\nRisk: critical\n' });
    gitc(dir, ['add', 'SPEC-x.md']);
    assert.deepEqual(lowered(['--staged']), ['SPEC-x.md: Risk in effect critical (SPEC-x.md) → routine (SPEC.md)']);
  } finally {
    cleanup(dir);
  }
});

test('configuration: lowering risk.default, raising the exploration factor or removing a hint is a loosening', () => {
  const a = mergeConfig({}, {});
  const b = (risk) => mergeConfig({ risk }, {});
  assert.deepEqual(configLoosening(a, b({ default: 'exploration' })), ['risk.default: "routine" → "exploration"']);
  assert.deepEqual(configLoosening(a, b({ default: 'critical' })), [], 'raising it is free');
  assert.deepEqual(configLoosening(a, b({ exploration_factor: 10 })), ['risk.exploration_factor: 5 → 10']);
  assert.deepEqual(configLoosening(a, b({ exploration_factor: 2 })), []);
  assert.equal(configLoosening(a, b({ hints: a.risk.hints.slice(1) })).length, 1);
  assert.deepEqual(configLoosening(a, b({ hints: [...a.risk.hints, 'ledger'] })), [], 'a hint added is free');
});

test('status: the tier, the hinted files below critical, the practices first at critical until recorded', () => {
  const dir = branchOf('routine', 2, { 'tasks/plan.md': '# Plan\n', 'tasks/todo.md': '# Tasks\n\n## Task 1: pay\n\n**Acceptance criteria:**\n- [ ] Paid\n' });
  try {
    writeFiles(dir, { 'src/payment/charge.js': 'x\n', 'src/author.js': 'y\n', 'SPEC-payments.md': '# Spec Delta\n\nStatus: implemented\n' });
    gitc(dir, ['add', '-A'], ['commit', '-qm', 'feat: charge']);
    let r = cli(dir, ['status', '--json']);
    assert.deepEqual(Object.keys(r.json.risk), ['tier', 'declared', 'invalid', 'spec', 'unreviewed_ceiling', 'hints', 'practices']);
    assert.equal(r.json.risk.tier, 'routine');
    assert.equal(r.json.risk.unreviewed_ceiling, 80);
    assert.deepEqual(r.json.risk.hints, ['src/payment/charge.js'], 'not author.js, not the spec');
    assert.match(cli(dir, ['status']).stdout, /⚠ risk routine, but the branch changes src\/payment\/charge\.js/);
    assert.equal(r.json.next[0].command, '/kaizen:build');

    writeFiles(dir, { 'SPEC.md': spec('Risk: critical') });
    r = cli(dir, ['status', '--json']);
    assert.deepEqual(r.json.risk.hints, [], 'critical: nothing to warn about');
    assert.equal(r.json.risk.unreviewed_ceiling, 0);
    assert.deepEqual(r.json.next.map((n) => n.command), ['/kaizen:doubt', '/kaizen:security', '/kaizen:build']);
    hook(REVIEW_HOOKS, { cwd: dir, session_id: 'S1', tool_name: 'Skill', tool_input: { skill: 'kaizen:doubt-driven-development' }, tool_response: '' }, ['--evidence']);
    r = cli(dir, ['status', '--json']);
    assert.deepEqual(r.json.next.map((n) => n.command), ['/kaizen:security', '/kaizen:build']);
    assert.match(r.json.risk.practices.doubt, /^\d{4}-/);

    writeFiles(dir, { 'SPEC.md': spec('Risk: exploration') });
    assert.equal(cli(dir, ['status', '--json']).json.risk.unreviewed_ceiling, 400);
    writeFiles(dir, { 'SPEC.md': spec('Risk: high') });
    assert.match(cli(dir, ['status']).stdout, /⚠ SPEC\.md: Risk "high" is not a tier .* applied as critical/);
  } finally {
    cleanup(dir);
  }
});

test('metrics.by_risk: throughput, rework, change failure rate and friction per tier, unknown when undeclared', () => {
  const dir = tempRepo({ '.kaizen/config.json': {}, 'SPEC.md': spec('Risk: critical') });
  try {
    writeFiles(dir, { 'a.js': '1\n' });
    gitc(dir, ['add', '-A'], ['commit', '-qm', 'feat: a']);
    writeFiles(dir, { 'SPEC-x.md': '# Spec Delta: X\n\nStatus: active\nRisk: exploration\n', 'x.js': '1\n' });
    gitc(dir, ['add', '-A'], ['commit', '-qm', 'feat: x prototype']);
    writeFiles(dir, { 'a.js': '2\n' });
    gitc(dir, ['commit', '-qam', 'fix: a']);
    gitc(dir, ['rm', '-q', 'SPEC.md'], ['commit', '-qm', 'docs: drop the spec']);
    logFriction(dir, { gate: 'push', kind: 'asked' }); // logged under the spec in effect: SPEC-x.md, exploration
    writeFiles(dir, { [statePath(dir, 'friction.jsonl').slice(dir.length + 1)]: `${readFileSync(statePath(dir, 'friction.jsonl'), 'utf8')}${JSON.stringify({ at: new Date().toISOString(), gate: 'push', kind: 'asked' })}\n` });
    const m = cli(dir, ['metrics', '--no-github']).json;
    assert.deepEqual(Object.keys(m.by_risk), ['exploration', 'routine', 'critical', 'unknown', 'method']);
    // critical: init, feat a, fix a (SPEC.md at those commits); feat a was followed by its fix.
    assert.deepEqual(m.by_risk.critical, { changes: 3, deployment_frequency_per_week: round1(3 / (90 / 7)), rework_rate: 0.33, change_failure_rate: 0.5, friction_events: 0 });
    assert.deepEqual(m.by_risk.exploration, { changes: 1, deployment_frequency_per_week: round1(1 / (90 / 7)), rework_rate: 0, change_failure_rate: 0, friction_events: 1 });
    assert.deepEqual(m.by_risk.unknown, { changes: 1, deployment_frequency_per_week: round1(1 / (90 / 7)), rework_rate: 0, change_failure_rate: 0, friction_events: 1 }, 'the spec gone; an event of 1.5');
    assert.deepEqual(m.by_risk.routine, { changes: 0, deployment_frequency_per_week: 0, rework_rate: null, change_failure_rate: null, friction_events: 0 });
    assert.equal(m.throughput.rework_rate, 0.2, 'the existing keys unchanged');
  } finally {
    cleanup(dir);
  }
});
const round1 = (x) => Math.round(x * 10) / 10;

test('evidence: the tier in effect; an invalid tier is null and never ready', () => {
  const dir = tempRepo({ '.kaizen/config.json': {}, 'SPEC.md': spec('Risk: exploration'), 'a.js': '1\n' });
  try {
    gitc(dir, ['checkout', '-q', '-b', 'feat/x']);
    writeFiles(dir, { 'a.js': '2\n' });
    gitc(dir, ['commit', '-qam', 'feat: x']);
    assert.equal(cli(dir, ['evidence', '--json']).json.risk, 'exploration');
    writeFiles(dir, { 'SPEC.md': spec('Risk: high') });
    const r = cli(dir, ['evidence', '--json']);
    assert.equal(r.json.risk, null);
    assert.equal(r.code, 3);
    assert.match(r.json.missing.join('\n'), /"high" is not a tier/);
  } finally {
    cleanup(dir);
  }
});
