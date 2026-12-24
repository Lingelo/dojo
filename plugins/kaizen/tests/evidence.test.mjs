// `kaizen evidence`: the JSON a software factory reads before it accepts a pull request (kaizen.evidence/1,
// a contract shared with the factory — its keys are pinned here), the text form, and the exit codes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, cli, gitc, personaReview, tempRepo, writeFiles } from './helpers.mjs';
import { appendState, worktreeTree, writeState } from '../scripts/lib.mjs';

const SPEC = '# Spec: Shop\n\n## Objective\nSell.\n\n## Success Criteria\n- Totals are exact to the cent\n- A refund restores the stock\n';

// A Kaizen repo with a feature branch carrying one commit.
function feature(branch = 'feat/SHOP-9-totals') {
  const dir = tempRepo({ '.kaizen/config.json': { docs_root: 'docs' }, 'app.js': 'a\n', 'SPEC.md': SPEC, 'docs/learnings/logic-errors/rounding.md': '---\ntitle: Rounding\n---\nbody\n' });
  gitc(dir, ['checkout', '-q', '-b', branch]);
  writeFiles(dir, { 'app.js': 'a\nb\n' });
  gitc(dir, ['commit', '-qam', 'feat: totals']);
  return dir;
}

test('the JSON carries exactly the keys of kaizen.evidence/1', () => {
  const dir = feature();
  try {
    const { json } = cli(dir, ['evidence', '--json']);
    assert.deepEqual(Object.keys(json), ['schema', 'repo', 'branch', 'head', 'base', 'risk', 'spec', 'criteria', 'review', 'quality_gate', 'weakening', 'friction', 'cost', 'learnings', 'ready', 'missing']);
    assert.equal(json.schema, 'kaizen.evidence/1');
    assert.deepEqual(Object.keys(json.spec), ['path', 'criteria_total', 'criteria_with_verify']);
    assert.deepEqual(Object.keys(json.review), ['recorded', 'head_reviewed', 'sha', 'at', 'model', 'findings']);
    assert.deepEqual(Object.keys(json.quality_gate), ['last', 'blocks']);
    assert.deepEqual(Object.keys(json.weakening), ['findings']);
    assert.deepEqual(Object.keys(json.friction), ['events', 'by_kind']);
    assert.deepEqual(Object.keys(json.cost), ['usd', 'tokens', 'by_model']);
    assert.deepEqual(Object.keys(json.learnings), ['cited', 'candidates']);
    assert.equal(json.branch, 'feat/SHOP-9-totals');
    assert.match(json.head, /^[0-9a-f]{40}$/);
    assert.equal(json.base, 'main');
    assert.equal(json.risk, 'routine', 'no Risk line: risk.default');
    assert.deepEqual(json.criteria.map((c) => [c.text, c.verify, c.status]), [['Totals are exact to the cent', null, 'no_verify'], ['A refund restores the stock', null, 'no_verify']]);
    assert.deepEqual(json.spec, { path: 'SPEC.md', criteria_total: 2, criteria_with_verify: 0 });
    assert.equal(json.learnings.candidates, 0, 'no friction, no inbox: no candidate (1.7.0)');
  } finally {
    cleanup(dir);
  }
});

test('ready only when a review that lets the push out covers HEAD: exit 0, otherwise 3 with the reason', () => {
  const dir = feature();
  try {
    let r = cli(dir, ['evidence', '--json']);
    assert.equal(r.code, 3);
    assert.equal(r.json.ready, false);
    assert.equal(r.json.review.recorded, false);
    assert.match(r.json.missing.join('\n'), /no review recorded/);

    personaReview(dir);
    r = cli(dir, ['evidence', '--json']);
    assert.equal(r.code, 0, r.stdout);
    assert.deepEqual([r.json.ready, r.json.missing], [true, []]);
    assert.equal(r.json.review.head_reviewed, true);
    assert.equal(r.json.review.sha, r.json.head);
    assert.equal(r.json.review.model, null, 'no model seen by the hook');
    assert.equal(r.json.review.findings, 0, 'Critical: None — no finding (findingsOf, 1.7.0)');

    writeFiles(dir, { 'app.js': 'a\nb\nc\n' });
    gitc(dir, ['commit', '-qam', 'feat: one more line']);
    r = cli(dir, ['evidence', '--json']);
    assert.equal(r.code, 3, 'one line after the review: the push gate would tolerate it, the factory does not');
    assert.equal(r.json.review.head_reviewed, false);
    assert.match(r.json.missing.join('\n'), /1 line\(s\) changed since the review/);

    personaReview(dir, '### Critical Issues\n- [app.js:3] c breaks the total\n');
    r = cli(dir, ['evidence', '--json']);
    assert.equal(r.code, 3);
    assert.equal(r.json.review.head_reviewed, true);
    assert.match(r.json.missing.join('\n'), /Critical/);
    assert.equal(r.json.review.findings, 1, 'one Critical finding counted');
  } finally {
    cleanup(dir);
  }
});

test('a review that covers HEAD but holds the branch: one missing line per cause, the same keys (1.7.1)', () => {
  const dir = feature();
  try {
    const held = (review, line, findings) => {
      personaReview(dir, review);
      const { code, json } = cli(dir, ['evidence', '--json']);
      assert.deepEqual([code, json.ready, json.review.recorded, json.review.head_reviewed, json.review.findings], [3, false, true, true, findings], review);
      assert.equal(json.missing.length, 1, json.missing.join('\n'));
      assert.match(json.missing[0], line);
      assert.deepEqual(Object.keys(json.review), ['recorded', 'head_reviewed', 'sha', 'at', 'model', 'findings']);
    };
    // Approved in words, with Required findings: `ready, 0 critical, 3 required` was ready evidence in 1.7.0.
    held('**Verdict:** APPROVE\n\n### Critical Issues\n- None\n\n### Required\n- one\n- two\n- three\n', /3 Required findings open: fix them, then run \/kaizen:review again/, 3);
    held('**Verdict : une correction requise avant le merge, aucun point critique.**\n\n## Requis\n\n**1. Le total est arrondi trop tôt**\n', /1 Required finding open: fix it/, 1);
    held('**Verdict:** REQUEST CHANGES\n', /asks for changes \(verdict concerns\)/, 0);
    held('### Critical Issues\n- the total is wrong\n\n### Required\n- one\n', /Critical issues \(verdict blocked\)/, 2);
    held('Done.', /no verdict Kaizen can read: run \/kaizen:review again/, null);

    personaReview(dir, '**Verdict : approuvé, aucun point critique ni requis.**\n\n## Suggestions\n- renommer une variable\n');
    assert.equal(cli(dir, ['evidence', '--json']).code, 0);
    // A newer review is under way: what it finds may contradict the record.
    writeState(dir, 'review-pending.json', { session: 'S2', source: 'code-review-and-quality', branch: 'feat/SHOP-9-totals', at: new Date(Date.now() + 1000).toISOString() });
    const { code, json } = cli(dir, ['evidence', '--json']);
    assert.equal(code, 3);
    assert.match(json.missing.join('\n'), /a review started at .* is not over/);
    // One that never ended stops holding when its mark expires.
    writeState(dir, 'review-pending.json', { session: 'S2', source: 'code-review-and-quality', branch: 'feat/SHOP-9-totals', at: new Date(Date.now() - 7 * 3600 * 1000).toISOString() });
    assert.equal(cli(dir, ['evidence', '--json']).code, 0);
  } finally {
    cleanup(dir);
  }
});

test('the facts come from what was recorded: quality gate, friction of the branch, cost, cited learnings, weakening', () => {
  const dir = feature();
  try {
    const at = new Date().toISOString();
    writeState(dir, 'quality.json', { last: 'green', blocks: 1, at, tree: worktreeTree(dir), head: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim() });
    appendState(dir, 'friction.jsonl', JSON.stringify({ at, gate: 'push', kind: 'asked', branch: 'feat/SHOP-9-totals' }));
    appendState(dir, 'friction.jsonl', JSON.stringify({ at, gate: 'quality', kind: 'blocked', branch: 'feat/SHOP-9-totals' }));
    appendState(dir, 'friction.jsonl', JSON.stringify({ at, gate: 'push', kind: 'asked', branch: 'feat/other' }));
    appendState(dir, 'ledger.jsonl', JSON.stringify({ at, item: 'SHOP-9', kind: 'feature', usage: { input_tokens: 1000000, output_tokens: 0, by_model: { opus: { input_tokens: 1000000, output_tokens: 0 } } } }));
    writeFiles(dir, { 'tasks/plan.md': '# Plan\n\nSee docs/learnings/logic-errors/rounding.md for the rounding.\n' });
    const { json } = cli(dir, ['evidence', '--json']);
    assert.deepEqual(json.quality_gate, { last: 'green', blocks: 1 });
    assert.deepEqual(json.friction, { events: 2, by_kind: { 'push.asked': 1, 'quality.blocked': 1 } }, 'only this branch’s events');
    assert.equal(json.cost.tokens, 1000000);
    assert.equal(json.cost.usd, 4, 'a million Opus input tokens at list price');
    assert.deepEqual(json.cost.by_model, { opus: { tokens: 1000000, usd: 4 } });
    assert.deepEqual(json.learnings.cited, ['docs/learnings/logic-errors/rounding.md']);
    assert.deepEqual(json.weakening, { findings: 0 });
  } finally {
    cleanup(dir);
  }
});

test('a file deleted or a binary changed after the review is not covered by it', () => {
  // Review of 1.5.0: counting only HEAD's text files let a deleted guard or test through as "covers HEAD".
  const dir = feature();
  try {
    writeFiles(dir, { 'guard.test.js': 'test("x", () => {});\n' });
    writeFileSync(join(dir, 'logo.png'), Buffer.from([0, 1, 2, 3, 0, 255]));
    gitc(dir, ['add', '-A'], ['commit', '-qm', 'test: guard']);
    personaReview(dir);
    assert.equal(cli(dir, ['evidence', '--json']).code, 0, 'reviewed as is');

    gitc(dir, ['rm', '-q', 'guard.test.js'], ['commit', '-qm', 'chore: drop the guard']);
    let r = cli(dir, ['evidence', '--json']);
    assert.equal(r.code, 3, 'a deletion after the review');
    assert.equal(r.json.review.head_reviewed, false);

    personaReview(dir);
    writeFileSync(join(dir, 'logo.png'), Buffer.from([0, 9, 9, 9, 0, 255]));
    gitc(dir, ['commit', '-qam', 'chore: new logo']);
    r = cli(dir, ['evidence', '--json']);
    assert.equal(r.code, 3, 'a binary change after the review');
    assert.match(r.json.missing.join('\n'), /1 line\(s\) changed/);

    // A scratch file in the reviewed tree that was never committed is not HEAD's content: still covered.
    writeFiles(dir, { 'notes.txt': 'scratch\n' });
    personaReview(dir);
    execFileSync('git', ['clean', '-qfd'], { cwd: dir });
    assert.equal(cli(dir, ['evidence', '--json']).code, 0, 'an untracked file gone since is no change to HEAD');

    // Reviewed uncommitted, then committed, then deleted (second review of 1.5.0): a change to HEAD.
    writeFiles(dir, { 't.test.js': 'test("t", () => {});\n' });
    personaReview(dir);
    gitc(dir, ['add', '-A'], ['commit', '-qm', 'test: t'], ['rm', '-q', 't.test.js'], ['commit', '-qm', 'chore: drop t']);
    r = cli(dir, ['evidence', '--json']);
    assert.equal(r.code, 3, 'a reviewed file deleted after being committed');
    // An empty file added after the review counts too.
    personaReview(dir);
    writeFiles(dir, { 'empty.txt': '' });
    gitc(dir, ['add', '-A'], ['commit', '-qm', 'chore: empty']);
    assert.equal(cli(dir, ['evidence', '--json']).code, 3, 'an empty file is a change');
  } finally {
    cleanup(dir);
  }
});

test('the quality gate result counts only for the content it ran on', () => {
  const dir = feature();
  try {
    const head = () => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
    // Green on uncommitted work, then committed as is: it ran on HEAD's content.
    writeFiles(dir, { 'app.js': 'a\nb\nc\n' });
    writeState(dir, 'quality.json', { last: 'green', blocks: 0, tree: worktreeTree(dir), head: head() });
    gitc(dir, ['commit', '-qam', 'feat: c']);
    assert.equal(cli(dir, ['evidence', '--json']).json.quality_gate.last, 'green');
    // A commit since the gate ran: green says nothing about HEAD.
    writeFiles(dir, { 'app.js': 'a\nb\nc\nd\n' });
    gitc(dir, ['commit', '-qam', 'feat: d']);
    assert.equal(cli(dir, ['evidence', '--json']).json.quality_gate.last, 'unknown');
    // A record without its tree (written before 1.5.0's review fix): unknown, never guessed.
    writeState(dir, 'quality.json', { last: 'green', blocks: 0, head: head() });
    assert.equal(cli(dir, ['evidence', '--json']).json.quality_gate.last, 'unknown');
  } finally {
    cleanup(dir);
  }
});

test('a mistyped option is a usage error (exit 2), not a check against the default base', () => {
  const dir = feature();
  try {
    assert.equal(cli(dir, ['evidence', '--bsae', 'main']).code, 2);
    assert.equal(cli(dir, ['evidence', '--json', '--base']).code, 2);
    assert.equal(cli(dir, ['evidence', '--json', '--base', '']).code, 2, 'an unset $BASE');
    assert.equal(cli(dir, ['evidence', '--json', '--base', 'no-such-ref']).code, 2, 'a base that is not there');
  } finally {
    cleanup(dir);
  }
});

test('nothing recorded: unknown, never invented', () => {
  const dir = feature('feat/plain');
  try {
    const { json } = cli(dir, ['evidence', '--json']);
    assert.deepEqual(json.quality_gate, { last: 'unknown', blocks: 0 });
    assert.deepEqual(json.friction, { events: 0, by_kind: {} });
    assert.deepEqual(json.cost, { usd: 0, tokens: 0, by_model: {} });
    assert.deepEqual(json.learnings.cited, []);
  } finally {
    cleanup(dir);
  }
});

test('--base, the text form and the exit code without --json; detached HEAD is never ready', () => {
  const dir = feature();
  try {
    personaReview(dir);
    const r = cli(dir, ['evidence', '--base', 'main']);
    assert.equal(r.code, 0);
    assert.match(r.stdout, /ready/i);
    assert.match(r.stdout, /feat\/SHOP-9-totals/);
    gitc(dir, ['checkout', '-q', '--detach']);
    const d = cli(dir, ['evidence', '--json']);
    assert.equal(d.code, 3);
    assert.equal(d.json.branch, null);
    assert.match(d.json.missing.join('\n'), /detached HEAD/);
    gitc(dir, ['checkout', '-q', '--orphan', 'feat/orphan'], ['commit', '-qm', 'chore: unrelated history']);
    assert.equal(cli(dir, ['evidence', '--json']).json.weakening.findings, null, 'no merge base with main: not analysed');
  } finally {
    cleanup(dir);
  }
});

test('status --json is a contract too: schema, state folders, next command and why', () => {
  const dir = feature();
  try {
    const { json } = cli(dir, ['status', '--json']);
    assert.equal(json.schema, 'kaizen.status/1');
    assert.deepEqual(Object.keys(json.state), ['shared', 'branch', 'worktree', 'inbox'], 'inbox added in 1.7.0: the folder a factory drops reports into');
    assert.equal(typeof json.next[0].command, 'string');
    assert.equal(typeof json.next[0].why, 'string');
  } finally {
    cleanup(dir);
  }
});
