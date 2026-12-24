// The learning loop (1.7.0): what the hooks record (a failure signature, the review's findings, the files of a
// weakening stop), `kaizen learn suggest` turning it and the inbox into candidates, `learn decide`, and what
// `status` and `evidence` say about them.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { failureLine, failureSignature, normalizeLine } from '../scripts/learn.mjs';
import { findingsOf, verdictOf } from '../scripts/review-state.mjs';
import { appendState, realPath } from '../scripts/lib.mjs';
import { GATE, POST_EDIT, REVIEW_GATE, cleanup, cli, gitc, hook, personaReview, statePath, tempRepo, writeFiles } from './helpers.mjs';

const BRANCH = 'feat/SHOP-7-totals';
const friction = (dir) => readFileSync(statePath(dir, 'friction.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const seed = (dir, events) => {
  const at = Date.now();
  events.forEach((e, i) => appendState(dir, 'friction.jsonl', JSON.stringify({ at: new Date(at - (events.length - i) * 60000).toISOString(), branch: BRANCH, ...e })));
};
const suggest = (dir) => cli(dir, ['learn', 'suggest', '--json']).json;

// A Kaizen repo on a feature branch whose check fails while `flag` is not "ok", with an output that changes
// between runs (a duration) but not its cause.
function repo(extraConfig = {}) {
  const dir = tempRepo({
    '.kaizen/config.json': { verify: { test: 'node check.js' }, gate: { max_blocks: 3 }, ...extraConfig },
    'check.js': "const f = require('fs').readFileSync('flag', 'utf8').trim();\nif (f !== 'ok') {\n  console.log('TAP version 13');\n  console.log(`not ok 1 - totals are exact to the cent (${Date.now() % 1000} ms) at ${process.cwd()}/src/totals.js:12`);\n  console.log('# fail 1');\n  process.exit(1);\n}\nconsole.log('ok 1');\n",
    flag: 'red\n',
    'app.js': '1\n',
  });
  gitc(dir, ['checkout', '-qb', BRANCH]);
  return dir;
}
const stop = (dir) => spawnSync(process.execPath, [GATE], { input: JSON.stringify({ cwd: dir, session_id: 'S1' }), encoding: 'utf8' });
const edit = (dir, file) => hook(POST_EDIT, { cwd: dir, session_id: 'S1', tool_name: 'Edit', tool_input: { file_path: join(dir, file) } });

test('failure signature: the same failure whatever its numbers and folders, another failure another signature', () => {
  const a = failureLine('TAP version 13\nnot ok 1 - totals (12 ms) at /tmp/a1b2/src/totals.js:12\n# fail 1\n');
  const b = failureLine('TAP version 13\nnot ok 1 - totals (907 ms) at /home/x/repo/src/totals.js:31\n# fail 1\n');
  assert.equal(a, 'not ok 1 - totals (12 ms) at /tmp/a1b2/src/totals.js:12', 'the first failing line, counters skipped');
  assert.equal(normalizeLine(a), normalizeLine(b));
  assert.equal(failureSignature(['test'], a), failureSignature(['test'], b));
  assert.notEqual(failureSignature(['test'], a), failureSignature(['test'], 'not ok 2 - refund restores the stock'));
  assert.notEqual(failureSignature(['test'], a), failureSignature(['lint'], a), 'the checks are part of it');
  assert.equal(failureLine('\x1b[31mError: boom\x1b[0m\n    at f (x.js:1)\n'), 'Error: boom', 'ANSI codes removed');
  assert.equal(failureLine('ERROR in /r/src/a.ts:3\n', '/r'), 'ERROR in src/a.ts:3', "the repository's path removed");
  assert.equal(failureLine(''), '');
});

test('quality gate: a block records its signature, line and files; green after a block logs quality.cleared', () => {
  const dir = repo();
  try {
    writeFiles(dir, { 'app.js': '2\n' });
    edit(dir, 'app.js');
    assert.equal(stop(dir).status, 2);
    assert.equal(stop(dir).status, 2);
    const blocked = friction(dir).filter((e) => e.gate === 'quality' && e.kind === 'blocked');
    assert.equal(blocked.length, 2);
    assert.match(blocked[0].signature, /^[0-9a-f]{10}$/);
    assert.equal(blocked[0].signature, blocked[1].signature, 'same failure, other duration: one signature');
    assert.match(blocked[0].line, /^not ok 1 - totals are exact to the cent/);
    assert.ok(!blocked[0].line.includes(dir), 'no absolute path of the repository in the log');
    assert.deepEqual(blocked[0].files, ['app.js']);
    writeFiles(dir, { flag: 'ok\n' });
    assert.equal(stop(dir).status, 0);
    const cleared = friction(dir).filter((e) => e.kind === 'cleared');
    assert.equal(cleared.length, 1);
    assert.deepEqual([cleared[0].gate, cleared[0].blocks, cleared[0].signature, cleared[0].checks], ['quality', 2, blocked[0].signature, ['test']]);
    // Green with no block before: nothing to clear.
    edit(dir, 'app.js');
    assert.equal(stop(dir).status, 0);
    assert.equal(friction(dir).filter((e) => e.kind === 'cleared').length, 1);
  } finally {
    cleanup(dir);
  }
});

test("findingsOf reads agent-skills' review template: sections, labels, None not counted, sub-bullets not findings", () => {
  const review = [
    '## Review Summary',
    '**Verdict:** REQUEST CHANGES',
    '### Critical Issues',
    '- [src/pay.js:12] the refund is applied twice',
    '  - detail of the same finding',
    '### Required Changes',
    '- [src/totals.js:3] rounding loses a cent',
    '1. missing test for the empty cart',
    '### Optional',
    '- None',
    '### Nits',
    '- naming',
    '### What\'s Done Well',
    '- clear tests',
  ].join('\n');
  const f = findingsOf(review);
  assert.deepEqual([f.critical, f.required, f.optional, f.nit], [1, 2, 0, 1]);
  assert.equal(f.items[0].text, '[src/pay.js:12] the refund is applied twice');
  assert.deepEqual([findingsOf('### Critical Issues\n- None\n### Required Changes\n- n/a\n').critical, findingsOf('### Critical Issues\n- None\n').required], [0, 0]);
  const labels = findingsOf('**Critical:** secrets logged in clear\n- Required: no timeout on the call\nCritical: None\n');
  assert.deepEqual([labels.critical, labels.required], [1, 1]);
  assert.deepEqual([findingsOf('').critical, findingsOf(null).nit], [0, 0]);
});

test('a review written in French: "Aucun." is no finding, and no blocked verdict (found by the reviewer evaluation)', () => {
  const fr = '### Critical Issues\n- Aucun.\n### Required Changes\n- Rien à signaler\n- [a.js:3] le total perd un centime\nCritical: Aucune\n';
  const f = findingsOf(fr);
  assert.deepEqual([f.critical, f.required], [0, 1]);
  assert.equal(verdictOf(fr), 'concerns', 'no verdict line: its Required finding asks for changes (1.7.1)');
  assert.equal(verdictOf('**Verdict:** APPROVE\n\n### Critical Issues\n- Néant\n'), 'ready');
  assert.equal(verdictOf('### Critical Issues\n- Aucun test ne couvre le remboursement\n'), 'blocked', 'a finding that starts with "Aucun" is still one');
});

test('one reader for the verdict and the findings: a numbered Critical list blocks; a none-word followed by anything still counts (reviews of 1.7.0)', () => {
  const numbered = '### Critical Issues\n1. `a.js:3` SQL injection in the search\n### Required Changes\nNone\n**Verdict:** APPROVE\n';
  assert.equal(findingsOf(numbered).critical, 1);
  assert.equal(verdictOf(numbered), 'blocked', 'never ready beside findings.critical = 1');
  assert.equal(verdictOf('### Critical Issues\n1) the refund double-credits\n'), 'blocked');
  assert.equal(verdictOf('**[Critical]** — the token is logged\n'), 'blocked');
  const plain = '**Verdict:** APPROVE\n\n### Critical Issues\n- None.\n- No issues found\n- Aucun\n';
  assert.deepEqual([findingsOf(plain).critical, verdictOf(plain)], [0, 'ready']);
  for (const back of [
    '- None — nothing blocks the merge.', // fail-closed: the explanation is not read
    '- None — but the token is logged',
    '- Nothing, except that the refund double-credits',
    '- Aucun, mais le jeton est journalisé',
    // Second review of 1.7.0: a finding that starts with a none-word, then points at code.
    '1. Nothing, at any point, escapes name before the SQL query (src/db.js:12)',
    '- Nothing (no check at all) stops a path traversal in upload.js:40',
    '- None — `escape()` is skipped on the search path',
    '- Nothing: the handler at api/upload.ts accepts ../ paths',
  ]) {
    assert.equal(verdictOf(`### Critical Issues\n${back}\n`), 'blocked', back);
  }
});

test('the review hook records the findings and the reviewed head; evidence reports the Critical and Required count', () => {
  const dir = repo();
  try {
    personaReview(dir, '### Critical Issues\n- [app.js:1] wrong total\n### Required Changes\n- [app.js:1] no test\n- [check.js:2] flaky output\n');
    const rec = friction(dir).find((e) => e.kind === 'review_recorded');
    assert.deepEqual(rec.findings, { critical: 1, required: 2, optional: 0, nit: 0 });
    assert.equal(rec.titles.length, 3);
    assert.match(rec.titles[0], /^critical: \[app\.js:1\] wrong total$/);
    assert.match(rec.head, /^[0-9a-f]{40}$/);
    assert.equal(cli(dir, ['evidence', '--json']).json.review.findings, 3);
  } finally {
    cleanup(dir);
  }
});

test('learn suggest: quality blocked twice on one signature, then cleared — with symptom, evidence, files, problem_type', () => {
  const dir = repo();
  try {
    writeFiles(dir, { 'app.js': '2\n' });
    edit(dir, 'app.js');
    stop(dir);
    assert.deepEqual(suggest(dir).candidates, [], 'one block is ordinary red: no candidate');
    stop(dir);
    writeFiles(dir, { flag: 'ok\n' });
    gitc(dir, ['add', '-A'], ['commit', '-qm', 'fix: the totals are exact']);
    stop(dir);
    const r = suggest(dir);
    assert.equal(r.schema, 'kaizen.learn-suggest/1');
    assert.equal(r.candidates.length, 1);
    const c = r.candidates[0];
    assert.match(c.id, /^q[0-9a-f]{8}$/);
    assert.equal(c.source, 'quality');
    assert.equal(c.branch, BRANCH);
    assert.match(c.symptom, /blocked 2 time\(s\) on test: not ok 1 - totals are exact to the cent/);
    assert.equal(c.cause, null, 'nothing points at a cause: null, never invented');
    assert.deepEqual(c.files, ['app.js']);
    assert.equal(c.problem_type, 'test_failure');
    assert.equal(c.resolved, true);
    assert.deepEqual(c.evidence.events.map((e) => e.kind), ['blocked', 'blocked']);
    assert.ok(c.evidence.commits.some((s) => /fix: the totals are exact/.test(s)), 'the commit that fixed it');
    assert.equal(suggest(dir).candidates[0].id, c.id, 'stable id');
  } finally {
    cleanup(dir);
  }
});

test('learn suggest: escalation, contract and weakening stops, older events without signature (low confidence)', () => {
  const dir = repo();
  try {
    seed(dir, [
      { gate: 'quality', kind: 'escalated', checks: ['build'], blocks: 2, signature: 'abcdef0123' },
      { gate: 'contract', kind: 'asked', file: 'SPEC.md', contract: 'success criteria' },
      { gate: 'contract', kind: 'confirm_asked', file: 'SPEC.md', contract: 'success criteria' },
      { gate: 'weakening', kind: 'asked', kinds: ['assertions_removed'], files: ['test/totals.test.js'], findings: 1 },
      { gate: 'weakening', kind: 'stop_blocked', kinds: ['assertions_removed'], files: ['test/totals.test.js'], findings: 1 },
      { gate: 'quality', kind: 'blocked', checks: ['lint'] },
      { gate: 'quality', kind: 'blocked', checks: ['lint'] },
      { gate: 'quality', kind: 'released', checks: ['lint'] },
      { gate: 'push', kind: 'asked', reason: 'not_reviewed' },
    ]);
    const by = Object.fromEntries(suggest(dir).candidates.map((c) => [`${c.source}:${c.problem_type}`, c]));
    assert.deepEqual(Object.keys(by).sort(), ['contract:workflow_issue', 'quality:build_error', 'quality:developer_experience', 'weakening:test_failure']);
    assert.match(by['quality:build_error'].symptom, /escalated to a stronger model/);
    assert.match(by['quality:build_error'].cause, /^supposed: /);
    assert.equal(by['quality:developer_experience'].confidence, 'low', 'no signature (before 1.7.0): grouped by checks');
    assert.equal(by['quality:developer_experience'].resolved, false, 'released still red');
    assert.match(by['contract:workflow_issue'].symptom, /change the frozen success criteria of SPEC\.md .*person was asked to confirm/);
    assert.deepEqual(by['contract:workflow_issue'].files, ['SPEC.md']);
    assert.match(by['weakening:test_failure'].symptom, /stopped 2 change\(s\) that removed assertions/);
    assert.deepEqual(by['weakening:test_failure'].files, ['test/totals.test.js']);
    for (const c of Object.values(by)) for (const k of ['id', 'source', 'branch', 'symptom', 'cause', 'evidence', 'files', 'problem_type', 'resolved']) assert.ok(k in c, `${c.source}: ${k}`);
  } finally {
    cleanup(dir);
  }
});

test('learn suggest: an episode ends at its own green or give-up — a later green on another failure proves nothing (review of 1.7.0)', () => {
  const dir = repo();
  try {
    seed(dir, [
      { gate: 'quality', kind: 'blocked', checks: ['test'], signature: 'aaaaaaaaaa', line: 'A fails' },
      { gate: 'quality', kind: 'blocked', checks: ['test'], signature: 'aaaaaaaaaa', line: 'A fails' },
      { gate: 'quality', kind: 'released', checks: ['test'], signature: 'aaaaaaaaaa', line: 'A fails' },
      { gate: 'quality', kind: 'blocked', checks: ['test'], signature: 'bbbbbbbbbb', line: 'B fails' },
      { gate: 'quality', kind: 'blocked', checks: ['test'], signature: 'bbbbbbbbbb', line: 'B fails' },
      { gate: 'quality', kind: 'cleared', checks: ['test'], blocks: 2, signature: 'bbbbbbbbbb' },
    ]);
    const by = Object.fromEntries(suggest(dir).candidates.map((c) => [c.symptom.match(/[AB] fails/)[0], c.resolved]));
    assert.deepEqual(by, { 'A fails': false, 'B fails': true });
  } finally {
    cleanup(dir);
  }
});

test('learn suggest: a review whose findings a later review cleared, with the commits between', () => {
  const dir = repo();
  try {
    personaReview(dir, '### Critical Issues\n- [app.js:1] the refund token is logged in clear\n');
    writeFiles(dir, { 'app.js': 'fixed\n' });
    gitc(dir, ['add', '-A'], ['commit', '-qm', 'fix: stop logging the token']);
    assert.deepEqual(suggest(dir).candidates, [], 'not reviewed again yet: the fix is not proven');
    personaReview(dir, '**Verdict:** APPROVE\n\n### Critical Issues\n- None\n');
    const [c] = suggest(dir).candidates;
    assert.equal(c.source, 'review');
    assert.match(c.symptom, /found 1 Critical\/Required finding\(s\) on feat\/SHOP-7-totals, none left at the next review: \[app\.js:1\] the refund token is logged in clear/);
    assert.match(c.cause, /^supposed \(the reviewer's words\): /);
    assert.equal(c.problem_type, 'security_issue');
    assert.deepEqual(c.files, ['app.js']);
    assert.ok(c.evidence.commits.some((s) => /stop logging the token/.test(s)));
    assert.equal(c.resolved, true);
  } finally {
    cleanup(dir);
  }
});

test('the inbox: a report written as a user saw it is a candidate, a scenario is skipped with its reason; evidence counts the branch’s', () => {
  const dir = repo();
  try {
    const inbox = cli(dir, ['status', '--json']).json.state.inbox;
    // Both sides as real paths: the CLI starts from git's top level (macOS /private/var, Windows long names),
    // the test from its temp folder (/var, RUNNER~1). The inbox does not exist yet: realPath resolves its parent.
    assert.equal(realPath(inbox), realPath(statePath(dir, 'inbox')));
    mkdirSync(inbox, { recursive: true });
    writeFileSync(join(inbox, '001-total.md'), `---\ntitle: The cart total is one cent off after a refund\nbranch: ${BRANCH}\nfiles:\n  - src/totals.js\n---\nI refunded one item of three and the total showed 19.99 instead of 20.00.\n`);
    writeFileSync(join(inbox, '002-slow.md'), 'Search takes ten seconds\n\nTyping in the search box freezes the page for ten seconds, it is slow.\n');
    writeFileSync(join(inbox, '003-scenario.md'), 'Scenario: refund\nGiven a cart of three items\nWhen one is refunded\nThen the total is 20.00\n');
    writeFileSync(join(inbox, 'notes.txt'), 'not a report');
    const r = suggest(dir);
    assert.deepEqual(r.candidates.map((c) => [c.source, c.symptom, c.problem_type, c.branch]), [
      ['inbox', 'The cart total is one cent off after a refund', 'logic_error', BRANCH],
      ['inbox', 'Search takes ten seconds', 'performance_issue', null],
    ]);
    assert.deepEqual(r.candidates[0].files, ['src/totals.js']);
    assert.equal(r.candidates[0].evidence.report, 'inbox/001-total.md');
    assert.match(r.candidates[0].evidence.excerpt, /19\.99 instead of 20\.00/);
    assert.deepEqual(r.skipped.map((s) => s.report), ['inbox/003-scenario.md']);
    assert.match(r.skipped[0].reason, /test scenario/);
    assert.equal(cli(dir, ['evidence', '--json']).json.learnings.candidates, 1, 'the report naming the branch, not the other');
  } finally {
    cleanup(dir);
  }
});

test('learn decide: a decided candidate is no longer suggested; outcome, learning and reason checked; unknown id exit 2', () => {
  const dir = repo();
  try {
    seed(dir, [
      { gate: 'contract', kind: 'asked', file: 'SPEC.md' },
      { gate: 'weakening', kind: 'asked', kinds: ['test_disabled'], files: ['t.test.js'] },
    ]);
    const [a, b] = suggest(dir).candidates;
    assert.equal(cli(dir, ['learn', 'decide', a.id, '--outcome', 'written']).code, 2, 'written needs the learning');
    assert.equal(cli(dir, ['learn', 'decide', a.id, '--outcome', 'written', '--learning', 'docs/learnings/x.md']).code, 2, 'the learning must exist');
    assert.equal(cli(dir, ['learn', 'decide', b.id, '--outcome', 'dropped']).code, 2, 'dropped needs the reason');
    assert.equal(cli(dir, ['learn', 'decide', b.id, '--outcome', 'maybe']).code, 2);
    const unknown = cli(dir, ['learn', 'decide', 'q00000000', '--outcome', 'dropped', '--reason', 'x']);
    assert.equal(unknown.code, 2);
    assert.match(unknown.stderr, /unknown candidate\(s\) q00000000/);
    writeFiles(dir, { 'docs/learnings/workflow/spec-gap.md': '---\ntitle: x\n---\n', 'README.md': '# x\n' });
    assert.equal(cli(dir, ['learn', 'decide', a.id, '--outcome', 'written', '--learning', 'README.md']).code, 2, 'a file outside the learnings is no learning');
    assert.equal(cli(dir, ['learn', 'decide', a.id, '--outcome', 'written', '--learning', 'docs/learnings/../../README.md']).code, 2);
    assert.equal(cli(dir, ['learn', 'decide', a.id, '--outcome', 'written', '--learning', 'docs/learnings/workflow/spec-gap.md']).code, 0);
    assert.equal(cli(dir, ['learn', 'decide', b.id, '--outcome', 'dropped', '--reason', 'flaky test, fixed upstream']).code, 0);
    const r = suggest(dir);
    assert.deepEqual([r.candidates.length, r.decided], [0, 2]);
    const decisions = JSON.parse(readFileSync(statePath(dir, 'learn-candidates.json'), 'utf8'));
    assert.deepEqual([decisions[a.id].outcome, decisions[a.id].learning, decisions[b.id].reason], ['written', 'docs/learnings/workflow/spec-gap.md', 'flaky test, fixed upstream']);
    assert.equal(cli(dir, ['learn', 'suggest', '--bogus']).code, 2);
    assert.match(cli(dir, ['learn', 'suggest']).stdout, /No learning candidate since 90d \(2 decided\)/);
  } finally {
    cleanup(dir);
  }
});

// macOS' /var → /private/var and Windows' RUNNER~1: the root comes from git, a factory may name the learning
// through a link or a short name. The same comparison on every platform, through a link of the test's own.
test('learn decide: an absolute learning path through a symbolic link is the same learning, recorded relative to the root', () => {
  const dir = repo();
  const link = `${dir}-link`;
  try {
    symlinkSync(dir, link, process.platform === 'win32' ? 'junction' : 'dir');
    seed(dir, [{ gate: 'contract', kind: 'asked', file: 'SPEC.md' }]);
    const [a] = suggest(dir).candidates;
    writeFiles(dir, { 'docs/learnings/workflow/spec-gap.md': '---\ntitle: x\n---\n', 'README.md': '# x\n' });
    assert.equal(cli(dir, ['learn', 'decide', a.id, '--outcome', 'written', '--learning', join(link, 'README.md')]).code, 2, 'outside the learnings, through the link too');
    assert.equal(cli(dir, ['learn', 'decide', a.id, '--outcome', 'written', '--learning', join(link, 'docs', 'learnings', 'workflow', 'spec-gap.md')]).code, 0);
    const decisions = JSON.parse(readFileSync(statePath(dir, 'learn-candidates.json'), 'utf8'));
    assert.equal(decisions[a.id].learning, 'docs/learnings/workflow/spec-gap.md');
  } finally {
    cleanup(link);
    cleanup(dir);
  }
});

test('status proposes /kaizen:learn after the cycle’s command, before the next spec when the cycle is done', () => {
  const dir = repo();
  try {
    const next = () => cli(dir, ['status', '--json']).json.next.map((n) => n.command);
    gitc(dir, ['checkout', '-q', 'main']);
    assert.deepEqual(next(), ['/kaizen:spec <what to build>'], 'no candidate: nothing about learning');
    seed(dir, [{ gate: 'contract', kind: 'asked', file: 'SPEC.md' }]);
    assert.deepEqual(next(), ['/kaizen:learn', '/kaizen:spec <what to build>'], 'cycle done: learn first');
    const st = cli(dir, ['status', '--json']).json;
    assert.deepEqual(st.learn, { candidates: 1 });
    assert.match(st.next[0].why, /1 learning candidate\(s\)/);
    gitc(dir, ['checkout', '-q', BRANCH]);
    writeFiles(dir, { 'app.js': 'changed\n' });
    gitc(dir, ['commit', '-qam', 'feat: change']);
    assert.deepEqual(next(), ['/kaizen:review', '/kaizen:learn'], 'the cycle’s command stays next[0]');
    assert.match(cli(dir, ['status']).stdout, /→ \/kaizen:learn — 1 learning candidate/);
  } finally {
    cleanup(dir);
  }
});

test('the review gate refuses Claude’s writes to the inbox: the factory files the reports, not the generator', () => {
  const dir = repo();
  try {
    const inbox = statePath(dir, 'inbox');
    const gate = (payload) => spawnSync(process.execPath, [REVIEW_GATE], { input: JSON.stringify({ cwd: dir, ...payload }), encoding: 'utf8' });
    const w = gate({ tool_name: 'Write', tool_input: { file_path: join(inbox, 'mine.md') } });
    assert.equal(w.status, 2);
    assert.match(w.stderr, /the inbox \(inbox\/\) only by the factory/);
    assert.equal(gate({ tool_name: 'Bash', tool_input: { command: `echo hi > "${join(inbox, 'mine.md')}"` } }).status, 2);
    assert.equal(gate({ tool_name: 'Bash', tool_input: { command: `rm -rf "${inbox}"` } }).status, 2);
    assert.equal(gate({ tool_name: 'Write', tool_input: { file_path: join(dir, 'docs', 'inbox', 'notes.md') } }).status, 0, 'a folder named inbox in the working tree is not the state');
    // A project with its own inbox (a mail app): every edit there stays free, by any tool.
    assert.equal(gate({ tool_name: 'Edit', tool_input: { file_path: join(dir, 'src', 'inbox', 'list.ts'), old_string: 'a', new_string: 'b' } }).status, 0);
    assert.equal(gate({ tool_name: 'Bash', tool_input: { command: 'mkdir -p src/inbox && echo x > src/inbox/a.txt' } }).status, 0);
    assert.equal(gate({ tool_name: 'Bash', tool_input: { command: 'rm -rf src/inbox && git mv old/inbox src/inbox' } }).status, 0);
    assert.equal(gate({ tool_name: 'Bash', tool_input: { command: 'node kaizen.mjs learn decide q1 --outcome dropped --reason "flaky"' } }).status, 0, 'the CLI records decisions');
  } finally {
    cleanup(dir);
  }
});
