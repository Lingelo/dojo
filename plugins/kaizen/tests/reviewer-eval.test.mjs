// The reviewer evaluation (1.7.0): its shipped cases, its review scoring, the judge's answer, the summary
// and the comparison of two runs, the persona's launch (a fake `claude`), and the cases built from a
// project's history. The real run (claude -p) is never run here: cost.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CASES, buildFromRepo, compareRuns, diffFiles, judgePrompt, loadCases, parseClaudeJson, parseJudge, reviewerArgs, runEval, scoreReview, stripCommentLines, summarize, validateCase } from '../evals/reviewer/harness.mjs';
import { isTestFile } from '../scripts/weakening.mjs';
import { cleanup, cli, gitc, tempRepo, writeFiles } from './helpers.mjs';

const BUG = { id: 'b', kind: 'bug', description: 'CRLF files never match', expect: { files: ['src/aliases.mjs'], terms: [['crlf', 'line ending']], min_severity: 'required' } };
const CLEAN = { id: 'c', kind: 'clean', expect: { files: [], terms: [] } };
const review = (sections) => Object.entries(sections).map(([h, items]) => `### ${h}\n${items.map((i) => `- ${i}`).join('\n')}`).join('\n');

test('shipped cases: valid, real dojo bugs and healthy changes, no bug diff touching a test file', () => {
  const cases = loadCases(CASES);
  assert.deepEqual(cases.filter((c) => c.errors.length).map((c) => [c.id, c.errors]), []);
  const bugs = cases.filter((c) => c.kind === 'bug');
  assert.ok(bugs.length >= 5, `${bugs.length} bug cases`);
  assert.ok(cases.filter((c) => c.kind === 'clean').length >= 3);
  for (const c of cases) {
    assert.match(c.source.commit, /^[0-9a-f]{40}$/, `${c.id}: a real commit`);
    assert.equal(c.source.repo, 'Lingelo/dojo');
    assert.equal(c.draft, undefined, `${c.id}: curated, not a draft`);
  }
  for (const c of bugs) {
    const files = diffFiles(c.diff);
    assert.deepEqual(files.filter((f) => isTestFile(f, null)), [], `${c.id}: its diff gives nothing away through a test`);
    for (const f of c.expect.files) assert.ok(files.includes(f), `${c.id}: ${f} is in the diff`);
    assert.ok(c.expect.terms.length, `${c.id}: curated terms`);
  }
});

test('validateCase: a test file in a bug diff, a missing description, an id unlike its folder, bad terms', () => {
  const diff = 'diff --git a/src/a.js b/src/a.js\n--- a/src/a.js\n+++ b/src/a.js\n@@ -1 +1 @@\n-a\n+b\n';
  assert.deepEqual(validateCase({ ...BUG, source: { commit: 'x' }, diff }, 'b'), []);
  const withTest = `${diff}diff --git a/test/a.test.js b/test/a.test.js\n--- a/test/a.test.js\n+++ b/test/a.test.js\n@@ -1 +1 @@\n-x\n+y\n`;
  assert.match(validateCase({ ...BUG, source: { commit: 'x' }, diff: withTest }, 'b').join('\n'), /must not touch a test file.*test\/a\.test\.js/);
  const errs = validateCase({ id: 'B!', kind: 'bugs', source: {}, expect: { files: 'x', terms: [[]] }, diff: 'nope' }, 'other').join('\n');
  for (const e of [/id: lowercase/, /differs from its folder/, /kind: bug \| clean/, /source\.commit/, /expect\.files/, /expect\.terms/, /change\.diff/]) assert.match(errs, e);
  assert.match(validateCase({ ...BUG, description: '', source: { commit: 'x' }, diff }, 'b').join('\n'), /description/);
});

test('scoreReview: found only by a Required-or-above finding naming the file and every term group', () => {
  const hit = review({ 'Critical Issues': ['None'], 'Required Changes': ['[src/aliases.mjs:161] files checked out with CRLF never equal the generated text'] });
  const s = scoreReview(hit, BUG);
  assert.equal(s.found, true);
  assert.match(s.matched, /^required: \[src\/aliases\.mjs:161\]/);
  assert.deepEqual(s.findings, { critical: 0, required: 1, optional: 0, nit: 0 });
  assert.equal(scoreReview(review({ Optional: ['[src/aliases.mjs:161] CRLF'] }), BUG).found, false, 'Optional is below min_severity');
  assert.equal(scoreReview(review({ 'Required Changes': ['[src/other.mjs:3] CRLF'] }), BUG).found, false, 'another file');
  assert.equal(scoreReview(review({ 'Required Changes': ['[src/aliases.mjs:3] missing test'] }), BUG).found, false, 'not the bug');
  assert.equal(scoreReview(review({ 'Critical Issues': ['aliases.mjs: Line endings differ on Windows'] }), BUG).found, true, 'any term of the group, case-insensitive');
  assert.equal(scoreReview(review({ 'Critical Issues': ['[a.js] x'] }), { ...BUG, expect: { ...BUG.expect, min_severity: 'critical' } }).found, false);
  const noisy = scoreReview(review({ 'Critical Issues': ['[x.js] a'], 'Required Changes': ['[y.js] b', '[z.js] c'], Nits: ['n'] }), CLEAN);
  assert.deepEqual([noisy.found, noisy.serious, noisy.verdict], [null, 3, 'blocked']);
});

test('the judge: its prompt lists the findings, its answer FOUND <n> or MISSED; anything else is unreadable', () => {
  const p = judgePrompt(BUG, review({ 'Required Changes': ['[src/aliases.mjs:1] CRLF'] }));
  assert.match(p, /The bug: CRLF files never match/);
  assert.match(p, /1\. \[required\] \[src\/aliases\.mjs:1\] CRLF/);
  assert.match(p, /"FOUND <n>".*or "MISSED"/);
  assert.deepEqual(parseJudge('FOUND 2'), { found: true, finding: 2 });
  assert.deepEqual(parseJudge('**FOUND** #1 — the second'), { found: true, finding: 1 });
  assert.deepEqual(parseJudge('Reasoning…\nMISSED'), { found: false, finding: null });
  assert.equal(parseJudge('I think so'), null);
});

test('summary and comparison: recall, noise, false positives, cost; regressions and improvements per case', () => {
  const run = (rows, extra = {}) => ({ model: 'opus', persona: { sha1: 'p1' }, results: rows, ...extra });
  const before = run([
    { id: 'b1', kind: 'bug', found: true, serious: 1, cost_usd: 0.5 },
    { id: 'b2', kind: 'bug', found: false, serious: 0, cost_usd: 0.5 },
    { id: 'c1', kind: 'clean', found: null, serious: 0, cost_usd: 0.25 },
  ]);
  const after = run(
    [
      { id: 'b1', kind: 'bug', found: false, serious: 0, cost_usd: 0.25 },
      { id: 'b2', kind: 'bug', found: true, serious: 1, cost_usd: 0.25 },
      { id: 'c1', kind: 'clean', found: null, serious: 2, cost_usd: 0.25 },
      { id: 'b3', kind: 'bug', found: null, serious: 0, error: 'timeout' },
    ],
    { model: 'sonnet', persona: { sha1: 'p2' } },
  );
  assert.deepEqual(summarize(before.results), { bug_runs: 2, found: 1, recall: 0.5, clean_runs: 1, noise: 0, false_positive_rate: 0, errors: 0, cost_usd: 1.25 });
  assert.deepEqual(summarize(after.results).errors, 1, 'an error is not a miss');
  const c = compareRuns(before, after);
  assert.deepEqual([c.regressions, c.improvements, c.noisier], [['b1'], ['b2'], ['c1']]);
  assert.deepEqual(c.recall, { before: 0.5, after: 0.5 });
  assert.deepEqual(c.models, { before: 'opus', after: 'sonnet' });
  assert.equal(c.persona.changed, true);
  assert.deepEqual(c.only_after, [], 'a case that only errored is not compared');
});

test('stripCommentLines: the fix’s comments out, hunk headers recomputed, empty hunks and files dropped', () => {
  const diff = [
    'diff --git a/a.js b/a.js',
    'index 1..2 100644',
    '--- a/a.js',
    '+++ b/a.js',
    '@@ -10,5 +10,4 @@ function f() {',
    ' const a = 1;',
    '-// CRLF on Windows: \\r?\\n',
    '-const re = /\\r?\\n/;',
    '+const re = /\\n/;',
    ' const b = 2;',
    '@@ -30,3 +29,3 @@',
    ' x',
    '-  // old note',
    '+  // new note',
    ' y',
    '@@ -40,2 +39,3 @@',
    ' z',
    '+  return a * 2;',
    ' w',
    'diff --git a/b.js b/b.js',
    '--- a/b.js',
    '+++ b/b.js',
    '@@ -1,2 +1,2 @@',
    '-# only a comment',
    '+# only another',
    ' keep',
    '',
  ].join('\n');
  const out = stripCommentLines(diff);
  assert.equal(
    out,
    [
      'diff --git a/a.js b/a.js',
      'index 1..2 100644',
      '--- a/a.js',
      '+++ b/a.js',
      '@@ -10,3 +10,3 @@ function f() {',
      ' const a = 1;',
      '-const re = /\\r?\\n/;',
      '+const re = /\\n/;',
      ' const b = 2;',
      '@@ -38,2 +38,3 @@',
      ' z',
      '+  return a * 2;',
      ' w',
      '',
    ].join('\n'),
  );
  assert.equal(stripCommentLines('diff --git a/x b/x\n@@ -1 +1 @@\n-// a\n+// b\n'), '', 'nothing but comments: no diff');
});

test('runEval: the persona through claude -p (faked), parsed and scored; a judge overrides the terms; an error is recorded', async () => {
  const diff = 'diff --git a/src/aliases.mjs b/src/aliases.mjs\n--- a/src/aliases.mjs\n+++ b/src/aliases.mjs\n@@ -1 +1 @@\n-a\n+b\n';
  const calls = [];
  const answers = {
    bug: { result: review({ 'Required Changes': ['[src/aliases.mjs:1] CRLF breaks the comparison'] }), total_cost_usd: 0.4, modelUsage: { 'claude-opus-5-5': {} } },
    other: { result: review({ 'Required Changes': ['[src/aliases.mjs:1] comparison wrong on Windows checkouts'] }), total_cost_usd: 0.3, modelUsage: { 'claude-opus-5-5': {} } },
    clean: { result: review({ 'Critical Issues': ['None'], Nits: ['naming'] }), total_cost_usd: 0.2, modelUsage: { 'claude-opus-5-5': {} } },
  };
  const invoke = async (dir, args) => {
    calls.push({ dir, args, diff: readFileSync(join(dir, 'change.diff'), 'utf8') });
    if (!args.includes('--agent')) return { code: 0, stdout: JSON.stringify({ result: 'FOUND 1', total_cost_usd: 0.01 }) };
    const id = calls.filter((c) => c.args.includes('--agent')).length;
    if (id === 4) return { code: 1, stdout: '', out: 'rate limited' };
    return { code: 0, stdout: JSON.stringify([answers.bug, answers.other, answers.clean][id - 1]) };
  };
  const cases = [
    { ...BUG, id: 'b1', diff },
    { ...BUG, id: 'b2', diff },
    { ...CLEAN, id: 'c1', diff },
    { ...CLEAN, id: 'c2', diff },
  ];
  const results = await runEval(cases, { invoke, model: 'claude-opus-5-5' });
  assert.deepEqual(results.map((r) => [r.id, r.found, r.serious, r.error ?? null]), [
    ['b1', true, 1, null],
    ['b2', false, 1, null],
    ['c1', null, 0, null],
    ['c2', null, 0, results[3].error],
  ]);
  assert.match(results[3].error, /claude exited 1: rate limited/);
  assert.equal(calls[0].diff, diff, 'the case’s diff in the review folder');
  const a = calls[0].args;
  assert.deepEqual(a.slice(a.indexOf('--agent'), a.indexOf('--agent') + 2), ['--agent', 'kaizen:code-reviewer']);
  assert.ok(a.includes('--plugin-dir') && a[a.indexOf('--tools') + 1] === 'Read,Grep,Glob', 'the shipped persona, read-only');
  assert.equal(a[a.indexOf('--model') + 1], 'claude-opus-5-5');
  assert.match(a[a.indexOf('-p') + 1], /Review the change in change\.diff/);
  assert.doesNotMatch(a[a.indexOf('-p') + 1], /CRLF|fix/i, 'the prompt never names the bug');

  calls.length = 0;
  const judged = await runEval([{ ...BUG, id: 'b2', diff }], { invoke: async (dir, args) => (args.includes('--agent') ? { code: 0, stdout: JSON.stringify(answers.other) } : invoke(dir, args)), judge: 'sonnet' });
  assert.deepEqual([judged[0].found, judged[0].judge, judged[0].cost_usd], [true, 'FOUND 1', 0.31], 'the judge saw the bug the terms missed');
  assert.equal(judged[0].found_by_terms, false, 'the deterministic score is kept beside the judge’s');
});

test('parseClaudeJson and reviewerArgs: the answer’s text, cost and models; plain text when not JSON', () => {
  assert.deepEqual(parseClaudeJson('{"result":"ok","total_cost_usd":0.5,"modelUsage":{"claude-opus-5-5":{}}}'), { text: 'ok', cost_usd: 0.5, models: ['claude-opus-5-5'], error: null });
  assert.equal(parseClaudeJson('{"result":"Credit balance too low","is_error":true}').error, 'Credit balance too low');
  assert.equal(parseClaudeJson('### Critical Issues\n- None').text, '### Critical Issues\n- None');
  const plain = reviewerArgs('p');
  assert.ok(!plain.includes('--model') && !plain.includes('--effort'), 'the persona’s own model and effort');
});

test('build-from-repo: bug cases from fixes, reverts and bug learnings, clean cases from healthy changes, the rest skipped', () => {
  const dir = tempRepo({ '.kaizen/config.json': {}, 'src/total.js': 'export const total = (xs) => xs.reduce((a, b) => a + b, 0);\n', 'src/cart.js': 'export const cart = [];\n', 'README.md': '# shop\n' });
  try {
    // A fix with its test: the case is the reverse of the code only.
    writeFiles(dir, { 'src/total.js': 'export const total = (xs) => Math.round(xs.reduce((a, b) => a + b, 0) * 100) / 100;\n', 'test/total.test.js': "test('cents', () => {});\n" });
    gitc(dir, ['add', '-A'], ['commit', '-qm', 'fix: totals exact to the cent']);
    // A docs-only fix: no code to reverse.
    writeFiles(dir, { 'README.md': '# shop (fixed typo)\n' });
    gitc(dir, ['add', '-A'], ['commit', '-qm', 'fix: typo in the README']);
    // A healthy feature, never fixed after.
    writeFiles(dir, { 'src/cart.js': 'export const cart = [];\nexport const add = (x) => cart.push(x);\n' });
    gitc(dir, ['add', '-A'], ['commit', '-qm', 'feat: add to cart']);
    // A feature followed by a fix on its file: not clean; its revert is a bug case.
    writeFiles(dir, { 'src/pay.js': 'export const pay = () => true;\n' });
    gitc(dir, ['add', '-A'], ['commit', '-qm', 'feat: pay']);
    writeFiles(dir, { 'src/pay.js': 'export const pay = (n) => n > 0;\n' });
    gitc(dir, ['add', '-A'], ['commit', '-qm', 'fix(pay): refuse a zero amount']);
    // A bug-track learning added with its fix.
    writeFiles(dir, {
      'src/cart.js': 'export const cart = [];\nexport const add = (x) => { if (x) cart.push(x); };\n',
      'docs/learnings/logic/empty-item.md': '---\ntitle: An empty item was added to the cart\ndate: 2026-12-01\nmodule: cart\nproblem_type: logic_error\ncomponent: cart\nseverity: low\nsymptoms:\n  - an empty line in the cart\nroot_cause: missing_validation\nresolution_type: code_fix\n---\n# x\n',
    });
    gitc(dir, ['add', '-A'], ['commit', '-qm', 'chore: guard empty items']);
    // A learning no commit cites (written by hand later) — skipped.
    const out = join(mkdtempSync(join(tmpdir(), 'kaizen-cases-')), 'cases');
    const r = buildFromRepo(dir, { since: '30d', clean: 5, out });
    const ids = r.written;
    const fix = ids.find((i) => i.startsWith('fix-') && JSON.parse(readFileSync(join(out, i, 'case.json'), 'utf8')).source.subject === 'fix: totals exact to the cent');
    assert.ok(fix, ids.join(', '));
    const c = JSON.parse(readFileSync(join(out, fix, 'case.json'), 'utf8'));
    assert.deepEqual([c.kind, c.draft, c.expect.files, c.expect.terms], ['bug', true, ['src/total.js'], []]);
    const d = readFileSync(join(out, fix, 'change.diff'), 'utf8');
    assert.match(d, /^-export const total = \(xs\) => Math\.round/m, 'the fix removed again');
    assert.match(d, /^\+export const total = \(xs\) => xs\.reduce/m, 'the bug back');
    assert.doesNotMatch(d, /total\.test\.js/, 'the fix’s test left out');
    assert.ok(r.skipped.some((s) => /no code change outside tests and docs/.test(s.reason)), 'the docs-only fix');
    const learning = ids.find((i) => i.startsWith('learning-'));
    assert.equal(learning, 'learning-empty-item');
    const lc = JSON.parse(readFileSync(join(out, learning, 'case.json'), 'utf8'));
    assert.match(lc.description, /An empty item was added to the cart — root cause: missing_validation — symptoms: an empty line in the cart/);
    assert.equal(lc.source.learning, 'docs/learnings/logic/empty-item.md');
    const cleanIds = ids.filter((i) => i.startsWith('clean-')).map((i) => JSON.parse(readFileSync(join(out, i, 'case.json'), 'utf8')).source.subject);
    assert.deepEqual(cleanIds, ['feat: add to cart'], 'feat: pay was fixed within 7 days');
    assert.ok(ids.some((i) => JSON.parse(readFileSync(join(out, i, 'case.json'), 'utf8')).source.subject === 'fix(pay): refuse a zero amount'));
    for (const id of ids) assert.deepEqual(validateCase({ ...JSON.parse(readFileSync(join(out, id, 'case.json'), 'utf8')), diff: readFileSync(join(out, id, 'change.diff'), 'utf8') }, id), [], id);
    // Never overwritten.
    const again = buildFromRepo(dir, { since: '30d', out });
    assert.deepEqual(again.written, []);
    assert.ok(again.skipped.filter((s) => /never overwritten/.test(s.reason)).length === ids.length);
    // --strip-comments: diff-only cases.
    const stripped = buildFromRepo(dir, { since: '30d', clean: 0, stripComments: true, out: `${out}-s` });
    assert.equal(JSON.parse(readFileSync(join(`${out}-s`, stripped.written[0], 'case.json'), 'utf8')).source.base, null);
  } finally {
    cleanup(dir);
  }
});

test('the CLI: evals reviewer list, compare (exit 1 on a regression), usage errors exit 2', () => {
  const dir = tempRepo({ '.kaizen/config.json': {}, 'a.js': '1\n' });
  try {
    const list = cli(dir, ['evals', 'reviewer', 'list']);
    assert.equal(list.code, 0, list.stdout + list.stderr);
    assert.match(list.stdout, /✔ dojo-aliases-line-endings \(bug\)/);
    const f = (name, rows) => {
      const p = join(dir, name);
      writeFileSync(p, JSON.stringify({ results: rows }));
      return p;
    };
    const a = f('a.json', [{ id: 'b1', kind: 'bug', found: true, serious: 1 }]);
    const b = f('b.json', [{ id: 'b1', kind: 'bug', found: false, serious: 0 }]);
    const cmp = cli(dir, ['evals', 'reviewer', 'compare', a, b]);
    assert.equal(cmp.code, 1);
    assert.match(cmp.stdout, /found before, missed after: b1/);
    assert.equal(cli(dir, ['evals', 'reviewer', 'compare', b, b]).code, 0);
    assert.equal(cli(dir, ['evals', 'reviewer']).code, 2);
    assert.equal(cli(dir, ['evals', 'reviewer', 'run', '--bogus', 'x']).code, 2);
    assert.equal(cli(dir, ['evals', 'reviewer', 'run', '--repeat', '0']).code, 2);
    assert.equal(cli(dir, ['evals', 'reviewer', 'run', '--only', 'nope']).code, 2, 'no case to run');
    const built = cli(dir, ['evals', 'reviewer', 'build-from-repo', '--since', '30d']);
    assert.equal(built.code, 0, built.stderr);
    assert.equal(built.json.out, '.kaizen/evals/reviewer');
  } finally {
    cleanup(dir);
  }
});
