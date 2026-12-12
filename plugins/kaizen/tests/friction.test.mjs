// Friction: every stop by a guard rail is logged, and metrics read what the gates cost.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { friction } from '../scripts/metrics.mjs';
import { pushReasonKey } from '../scripts/lib.mjs';
import { GATE, PLUGIN, POST_EDIT, REVIEW_GATE, cleanup, cli, gitc, personaReview, tempRepo, writeFiles } from './helpers.mjs';

const SECRET_GATE = join(PLUGIN, 'scripts', 'secret-gate.mjs');
const run = (script, dir, payload) => spawnSync(process.execPath, [script], { input: JSON.stringify({ cwd: dir, ...payload }), encoding: 'utf8' });
const events = (dir) => readFileSync(join(dir, '.kaizen', 'state', 'friction.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('pushReasonKey: stable keys for the refusals of checkPush', () => {
  assert.equal(pushReasonKey({ reason: 'no review recorded for this branch' }), 'no_review');
  assert.equal(pushReasonKey({ review: {}, unreviewed_lines: 9, reason: '9 lines changed since the review (ceiling 3)' }), 'stale');
  assert.equal(pushReasonKey({ review: {}, unreviewed_lines: 0, reason: 'the last review returned ⛔ and nothing changed since' }), 'blocked_verdict');
});

test('the gates log their stops, and what lifts them', () => {
  const dir = tempRepo({ '.kaizen/config.json': { verify: { test: 'node -e "process.exit(1)"' } }, 'app.js': 'a\n' });
  gitc(dir, ['checkout', '-qb', 'feat/x']);
  writeFiles(dir, { 'app.js': 'a\nb\n' });
  gitc(dir, ['commit', '-qam', 'feat: b']);

  assert.equal(run(REVIEW_GATE, dir, { tool_name: 'Bash', tool_input: { command: 'git push -u origin feat/x' } }).status, 2);
  personaReview(dir);
  assert.equal(run(SECRET_GATE, dir, { tool_name: 'Bash', tool_input: { command: 'git commit --no-verify -m x' } }).status, 2);
  run(POST_EDIT, dir, { session_id: 'S1', tool_name: 'Edit', tool_input: { file_path: join(dir, 'app.js') } });
  assert.equal(run(GATE, dir, { session_id: 'S1' }).status, 2);

  assert.deepEqual(events(dir).map((e) => [e.gate, e.kind]), [
    ['push', 'asked'],
    ['push', 'review_recorded'],
    ['secrets', 'no_verify'],
    ['quality', 'blocked'],
  ]);
  const [push, , , quality] = events(dir);
  assert.equal(push.reason, 'no_review');
  assert.equal(push.branch, 'feat/x');
  assert.equal(push.source, 'claude');
  assert.deepEqual(quality.checks, ['test']);
  assert.match(readFileSync(join(dir, '.kaizen', 'state', '.gitignore'), 'utf8'), /\*/, 'never committed');
  cleanup(dir);
});

test('no log outside a Kaizen repo (the secret gate runs everywhere)', () => {
  const dir = tempRepo({ 'app.js': 'a\n' });
  assert.equal(run(SECRET_GATE, dir, { tool_name: 'Bash', tool_input: { command: 'git commit --no-verify -m x' } }).status, 2);
  assert.equal(existsSync(join(dir, '.kaizen')), false);
  cleanup(dir);
});

test('metrics friction: time stopped on push, skip share, checks that block, still waiting', () => {
  const dir = tempRepo({});
  const t = (min) => new Date(Date.UTC(2026, 9, 1, 10, min)).toISOString();
  const log = [
    { at: t(0), gate: 'push', kind: 'asked', reason: 'no_review', branch: 'a', source: 'claude' },
    { at: t(5), gate: 'push', kind: 'asked', reason: 'no_review', branch: 'a', source: 'claude' },
    { at: t(30), gate: 'push', kind: 'review_recorded', branch: 'a' },
    { at: t(31), gate: 'push', kind: 'asked', reason: 'stale', branch: 'b', source: 'claude' },
    { at: t(41), gate: 'push', kind: 'review_recorded', branch: 'b' },
    { at: t(42), gate: 'push', kind: 'asked', reason: 'no_review', branch: 'c', source: 'claude' },
    { at: t(43), gate: 'quality', kind: 'blocked', checks: ['lint', 'test'] },
    { at: t(44), gate: 'quality', kind: 'blocked', checks: ['test'] },
    { at: t(44), gate: 'quality', kind: 'escalated', checks: ['test'], blocks: 2 },
    { at: t(45), gate: 'quality', kind: 'released', checks: ['test'] },
    { at: t(46), gate: 'secrets', kind: 'refused', findings: 2 },
    { at: t(47), gate: 'state', kind: 'refused', source: 'claude' },
    { at: t(48), gate: 'push', kind: 'asked', reason: 'no_review', branch: 'd', source: 'claude' },
    { at: t(49), gate: 'push', kind: 'skip_confirm', reason: 'no_review', branch: 'd', source: 'claude' },
    { at: t(50), gate: 'secrets', kind: 'unreadable', source: 'claude' },
    { at: t(51), gate: 'contract', kind: 'unreadable', source: 'claude' },
    { at: t(52), gate: 'secrets', kind: 'unreadable', source: 'claude' },
  ];
  writeFiles(dir, { '.kaizen/state/friction.jsonl': `${log.map((e) => JSON.stringify(e)).join('\n')}\nnot json\n` });
  const f = friction(dir, new Date(Date.UTC(2026, 8, 1)));
  assert.equal(f.events, 17);
  assert.deepEqual(f.unreadable, { secrets: 2, contract: 1 }, 'commands blocked as unreadable, by gate');
  assert.equal(f.push.stopped, 5);
  assert.deepEqual(f.push.by_reason, { no_review: 4, stale: 1 });
  assert.equal(f.push.unblocked_median_minutes, 20, 'median of 30 (from the first stop) and 10');
  assert.equal(f.push.still_waiting, 1, 'c; d was pushed without a review');
  assert.equal(f.push.pushed_without_review, 1);
  assert.equal(f.reviews_recorded, 2);
  assert.equal(f.push.skip_share, 0.33, 'push without a review / (reviews + those)');
  assert.deepEqual(f.quality, { blocked: 2, released: 1, escalated: 1, by_check: { lint: 1, test: 2 } });
  assert.deepEqual(f.secrets, { refused: 1, no_verify: 0 });
  assert.deepEqual(f.other_refusals, { state: 1 });
  assert.equal(friction(dir, new Date(Date.UTC(2026, 10, 1))), null, 'nothing in the window');
  cleanup(dir);
});

test('metrics friction: the frozen contract and no-weakening stops, by kind', () => {
  const dir = tempRepo({});
  const t = (min) => new Date(Date.UTC(2026, 9, 1, 10, min)).toISOString();
  const log = [
    { at: t(0), gate: 'contract', kind: 'asked', file: 'SPEC.md', contract: 'spec' },
    { at: t(1), gate: 'contract', kind: 'confirm_asked', file: 'SPEC.md', contract: 'spec' },
    { at: t(2), gate: 'contract', kind: 'asked', file: 'CONSTRAINTS.md', contract: 'constraints' },
    { at: t(3), gate: 'weakening', kind: 'asked', kinds: ['test_disabled', 'assertions_removed'] },
    { at: t(4), gate: 'weakening', kind: 'refused', kinds: ['test_disabled'] },
    { at: t(5), gate: 'weakening', kind: 'stop_blocked', kinds: ['ci_disabled'] },
    { at: t(6), gate: 'contract', kind: 'asked', file: '.kaizen/config.json', contract: 'config' },
    { at: t(7), gate: 'weakening', kind: 'separate', files: ['tests/a.test.js'] },
  ];
  writeFiles(dir, { '.kaizen/state/friction.jsonl': `${log.map((e) => JSON.stringify(e)).join('\n')}\n` });
  const f = friction(dir, new Date(Date.UTC(2026, 8, 1)));
  assert.deepEqual(f.contract, { asked: 3, confirm_asked: 1, refused: 0, by_contract: { spec: 1, constraints: 1, config: 1 } });
  assert.deepEqual(f.weakening, { asked: 1, confirm_asked: 0, refused: 1, stop_blocked: 1, separate: 1, by_kind: { test_disabled: 1, assertions_removed: 1, ci_disabled: 1 } });
  cleanup(dir);
});
