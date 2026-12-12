// No weakening: the diff heuristics, the commit hook, the Stop hook and `weakening scan`.
// The weakening patterns are assembled at runtime, so that this file never weakens anything itself — and
// Kaizen's own gate reads it as it reads any test file.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { collectChanges, findWeakening, fingerprint, isCiFile, isTestFile, parseDiff } from '../scripts/weakening.mjs';
import { DEFAULT_CONFIG, loadConfig } from '../scripts/lib.mjs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { PLUGIN, POST_EDIT, cleanup, cli, gitc, hook, tempRepo, writeFiles } from './helpers.mjs';

const execGit = (dir, args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();

const GATE = join(PLUGIN, 'scripts', 'weakening-gate.mjs');
const C = DEFAULT_CONFIG;
const S = (...parts) => parts.join('');
// it.skip, describe.only, xit, @Disabled… never written whole in this file.
const SKIP = S('it', '.skip');
const ONLY = S('describe', '.only');
const TODO = S('it', '.todo');
const XIT = S('x', 'it');
const DISABLED = S('@Dis', 'abled');
const PYSKIP = S('@pytest.mark', '.skip');
const GOSKIP = S('t.Sk', 'ip(');
const RUSTIGNORE = S('#[ig', 'nore]');
const NODESKIP = S('{ sk', 'ip: true }');
const CONTINUE = S('continue-on-', 'error: true');
const ALLOW = S('allow_', 'failure: true');
const ORTRUE = S('|| ', 'true');

const lines = (arr, from = 1) => arr.map((text, i) => ({ line: from + i, text }));
const file = (path, { status = 'modified', added = [], removed = [], oldPath = path } = {}) => ({ path, oldPath, status, added: lines(added), removed: lines(removed) });
const kinds = (files, config = C) => findWeakening(files, config).map((f) => `${f.kind}:${f.file}`);

test('isTestFile / isCiFile: by path, across stacks; fixtures and docs are not tests', () => {
  for (const p of ['src/cart.test.ts', 'src/cart.spec.js', 'tests/test_cart.py', 'test/cart.rb', 'pkg/cart_test.go', 'src/test/java/CartTest.java', 'Cart.Tests/CartTests.cs', 'spec/cart_spec.rb', 'e2e/checkout.cy.ts', '__tests__/a.jsx']) assert.ok(isTestFile(p, C), p);
  for (const p of ['src/cart.ts', 'tests/fixtures/data.js', 'tests/README.md', 'src/latest.js', 'src/Contest.java', 'spec/billing.md']) assert.ok(!isTestFile(p, C), p);
  assert.ok(isTestFile('qa/checks/cart.js', { ...C, weakening: { ...C.weakening, tests: ['qa/checks/**'] } }));
  for (const p of ['.github/workflows/ci.yml', '.gitlab-ci.yml', '.circleci/config.yml', 'azure-pipelines.yml', 'Jenkinsfile', 'bitbucket-pipelines.yml']) assert.ok(isCiFile(p, C), p);
  assert.ok(!isCiFile('src/ci.yml', C));
  assert.ok(isCiFile('ci/pipeline.yml', { ...C, weakening: { ...C.weakening, ci: ['ci/*.yml'] } }));
});

test('tests disabled: skip, only, todo markers added across stacks', () => {
  const cases = [
    ['src/cart.test.js', S(SKIP, "('adds', () => {"), "it('adds', () => {"],
    ['src/cart.test.js', S(ONLY, "('cart', () => {"), "describe('cart', () => {"],
    ['src/cart.test.js', S(TODO, "('adds')"), "it('adds', () => {"],
    ['src/cart.test.js', S(XIT, "('adds', () => {"), "it('adds', () => {"],
    ['tests/cart.test.mjs', S("test('adds', ", NODESKIP, ', () => {'), "test('adds', () => {"],
    ['src/test/java/CartTest.java', DISABLED, ''],
    ['tests/test_cart.py', PYSKIP, ''],
    ['pkg/cart_test.go', S('\t', GOSKIP, '"flaky")'), ''],
    ['src/lib_test.rs', RUSTIGNORE, ''],
  ];
  for (const [path, add, rem] of cases) {
    const found = findWeakening([file(path, { added: [add], removed: rem ? [rem] : [] })], C);
    assert.deepEqual(found.map((f) => f.kind), ['test_disabled'], `${path}: ${add}`);
    assert.equal(found[0].line, 1);
  }
  // Removing a marker re-enables a test; a marker already there and kept is not new; a comment is not code.
  assert.deepEqual(kinds([file('a.test.js', { added: ["it('adds', () => {"], removed: [S(SKIP, "('adds', () => {")] })]), []);
  assert.deepEqual(kinds([file('a.test.js', { added: [S(SKIP, "('adds', () => { // flaky")], removed: [S(SKIP, "('adds', () => {")] })]), []);
  assert.deepEqual(kinds([file('a.test.js', { added: [S('// see ', SKIP, ' in the docs')] })]), []);
  // Outside test files the words mean nothing.
  assert.deepEqual(kinds([file('src/runner.js', { added: [S('if (opts', '.only) run(', ONLY, ')')] })]), []);
});

test('tests deleted or removed, assertions removed — net per file, moves and rewrites pass', () => {
  assert.deepEqual(kinds([file('src/cart.test.js', { status: 'deleted', removed: ["it('adds', () => {", 'expect(total).toBe(3);'] })]), ['test_deleted:src/cart.test.js']);
  // Moved: a deleted test file and an added one with the same name are one file.
  assert.deepEqual(kinds([file('src/cart.test.js', { status: 'deleted', removed: ["it('adds', () => {", 'expect(total).toBe(3);'] }), file('test/cart.test.js', { status: 'added', added: ["it('adds', () => {", 'expect(total).toBe(3);'] })]), []);
  assert.deepEqual(kinds([file('test/cart.test.js', { status: 'renamed', oldPath: 'src/cart.test.js' })]), []);
  assert.deepEqual(kinds([file('a.test.js', { removed: ["it('adds', () => {", 'expect(a).toBe(1);', '});'] })]), ['tests_removed:a.test.js', 'assertions_removed:a.test.js']);
  assert.deepEqual(kinds([file('a.test.js', { removed: ['expect(a).toBe(1);', 'expect(b).toBe(2);'], added: ['expect(a).toBe(1);'] })]), ['assertions_removed:a.test.js']);
  assert.deepEqual(kinds([file('a.test.js', { removed: ['expect(a).toBe(1);'], added: ['// expect(a).toBe(1);'] })]), ['assertions_removed:a.test.js'], 'commented out');
  // Rewritten, renamed, swapped: same count, no finding.
  assert.deepEqual(kinds([file('a.test.js', { removed: ["it('adds', () => {", 'expect(a).toBe(1);'], added: ["it('adds two numbers', () => {", 'expect(a).toEqual(1);'] })]), []);
  assert.deepEqual(kinds([file('tests/test_cart.py', { removed: ['def test_total():', '    assert total == 3'], added: ['def test_total_is_exact():', '    assert total == 3'] })]), []);
  assert.deepEqual(kinds([file('pkg/cart_test.go', { removed: ['func TestTotal(t *testing.T) {', '\tt.Errorf("bad")'] })]), ['tests_removed:pkg/cart_test.go', 'assertions_removed:pkg/cart_test.go']);
  assert.deepEqual(kinds([file('src/test/java/CartTest.java', { removed: ['@Test', 'assertEquals(3, total);'] })]), ['tests_removed:src/test/java/CartTest.java', 'assertions_removed:src/test/java/CartTest.java']);
  // A new test file adds; it never removes.
  assert.deepEqual(kinds([file('new.test.js', { status: 'added', added: ["it('x', () => {", 'expect(1).toBe(1);'] })]), []);
});

test('thresholds: coverage lowered or removed, maximums raised; raised coverage and unrelated numbers pass', () => {
  const t = (path, removed, added, status = 'modified') => kinds([file(path, { removed, added, status })]);
  assert.deepEqual(t('jest.config.js', ['    lines: 80,'], ['    lines: 70,']), ['threshold_lowered:jest.config.js']);
  assert.deepEqual(t('vitest.config.ts', ['      thresholds: { lines: 90, branches: 80 },'], ['      thresholds: { lines: 90, branches: 75 },']), ['threshold_lowered:vitest.config.ts']);
  assert.deepEqual(t('pyproject.toml', ['fail_under = 85'], ['fail_under = 80']), ['threshold_lowered:pyproject.toml']);
  assert.deepEqual(t('setup.cfg', ['fail_under = 85'], []), ['threshold_lowered:setup.cfg'], 'removed');
  assert.deepEqual(t('.github/workflows/ci.yml', ['      - run: pytest --cov-fail-under=90'], ['      - run: pytest --cov-fail-under=60']), ['threshold_lowered:.github/workflows/ci.yml']);
  assert.deepEqual(t('package.json', ['    "lint": "eslint . --max-warnings 0",'], ['    "lint": "eslint . --max-warnings 25",']), ['threshold_lowered:package.json']);
  assert.deepEqual(t('jest.config.js', ['    lines: 80,'], ['    lines: 85,']), []);
  assert.deepEqual(t('src/layout.ts', ['const lines = 80;'], ['const lines = 40;']), [], 'not a quality config');
  assert.deepEqual(t('.kaizen/config.json', ['  "pr": { "max_lines": 400 }'], ['  "pr": { "max_lines": 200 }']), []);
});

test('CI: jobs made non-blocking or disabled, checks removed, failures ignored', () => {
  const ci = '.github/workflows/ci.yml';
  assert.deepEqual(kinds([file(ci, { added: [`    ${CONTINUE}`] })]), [`ci_disabled:${ci}`]);
  assert.deepEqual(kinds([file('.gitlab-ci.yml', { added: [`  ${ALLOW}`] })]), ['ci_disabled:.gitlab-ci.yml']);
  assert.deepEqual(kinds([file(ci, { added: [S('    if', ': false')] })]), [`ci_disabled:${ci}`]);
  assert.deepEqual(kinds([file(ci, { status: 'deleted', removed: ['      - run: npm test'] })]), [`ci_disabled:${ci}`]);
  assert.deepEqual(kinds([file(ci, { removed: ['      - run: npm run lint', '      - run: npm test'], added: ['      - run: npm run build'] })]), [`ci_step_removed:${ci}`]);
  assert.deepEqual(kinds([file(ci, { removed: ['      - run: npm test'], added: [`      - run: npm test ${ORTRUE}`] })]), [`failure_ignored:${ci}`]);
  assert.deepEqual(kinds([file('package.json', { removed: ['    "test": "vitest run",'], added: [`    "test": "vitest run ${ORTRUE}",`] })]), ['failure_ignored:package.json']);
  assert.deepEqual(kinds([file('Makefile', { added: [`\tgo test ./... ${ORTRUE}`] })]), ['failure_ignored:Makefile']);
  // Rewritten steps, comments, a renamed step, an unrelated `|| true`: no finding.
  assert.deepEqual(kinds([file(ci, { removed: ['      - run: npm test'], added: ['      - run: npm test -- --ci'] })]), []);
  assert.deepEqual(kinds([file(ci, { added: [`    # ${CONTINUE} once the flaky job is fixed`] })]), []);
  assert.deepEqual(kinds([file(ci, { removed: ['      - name: Run tests'], added: ['      - name: Unit tests'] })]), []);
  assert.deepEqual(kinds([file(ci, { added: [`      - run: rm -rf dist ${ORTRUE}`] })]), []);
  assert.deepEqual(kinds([file(ci, { removed: [`    ${CONTINUE}`] })]), [], 'made blocking again');
});

test('ignore, fingerprint, and parseDiff on a real git diff (renames, deletions, hunks)', () => {
  const f = [file('legacy/old.test.js', { status: 'deleted', removed: ["it('x', () => {"] })];
  assert.deepEqual(kinds(f, { ...C, weakening: { ...C.weakening, ignore: ['legacy/**'] } }), []);
  const a = findWeakening([file('a.test.js', { added: [S(SKIP, "('x', () => {")] })], C);
  const b = findWeakening([file('a.test.js', { added: ['', S(SKIP, "('x', () => {")] })], C);
  assert.equal(fingerprint(a), fingerprint(b), 'line numbers do not change the question');
  assert.notEqual(fingerprint(a), fingerprint([]));
  const diff = [
    'diff --git a/src/cart.test.js b/src/cart.test.js',
    'index 1111111..2222222 100644',
    '--- a/src/cart.test.js',
    '+++ b/src/cart.test.js',
    '@@ -3,2 +3 @@ describe',
    "-  it('adds', () => {",
    '-    expect(1).toBe(1);',
    "+  it('adds', () => {",
    'diff --git a/old.test.js b/old.test.js',
    'deleted file mode 100644',
    '--- a/old.test.js',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    "-it('x', () => {});",
    'diff --git a/a.js b/b.js',
    'similarity index 100%',
    'rename from a.js',
    'rename to b.js',
    '',
  ].join('\n');
  const parsed = parseDiff(diff);
  assert.deepEqual(parsed.map((p) => [p.path, p.status]), [['src/cart.test.js', 'modified'], ['old.test.js', 'deleted'], ['b.js', 'renamed']]);
  assert.deepEqual(parsed[0].removed.map((l) => l.line), [3, 4]);
  assert.deepEqual(parsed[0].added.map((l) => l.line), [3]);
  assert.equal(parsed[2].oldPath, 'a.js');
});

test('collectChanges: staged, worktree with untracked files, a branch range; CRLF read as LF', () => {
  const dir = tempRepo({ 'src/cart.test.js': "it('adds', () => {\r\n  expect(1).toBe(1);\r\n});\r\n", 'src/a.js': 'x\n' });
  try {
    writeFiles(dir, { 'src/cart.test.js': "it('adds', () => {\r\n});\r\n", 'src/new.test.js': S(SKIP, "('later', () => {});\n") });
    let found = findWeakening(collectChanges(dir, { worktree: true, untrackedFiles: true }), C);
    assert.deepEqual(found.map((f) => f.kind).sort(), ['assertions_removed', 'test_disabled']);
    assert.deepEqual(findWeakening(collectChanges(dir, { staged: true }), C), [], 'nothing staged');
    gitc(dir, ['add', 'src/cart.test.js']);
    assert.deepEqual(findWeakening(collectChanges(dir, { staged: true }), C).map((f) => f.kind), ['assertions_removed']);
    gitc(dir, ['checkout', '-q', '-b', 'feat/x'], ['add', '-A'], ['commit', '-qm', 'x']);
    found = findWeakening(collectChanges(dir, { base: 'main' }), C);
    assert.deepEqual(found.map((f) => f.kind).sort(), ['assertions_removed', 'test_disabled']);
    // A test file moved with git mv.
    gitc(dir, ['mv', 'src/cart.test.js', 'test-moved.test.js']);
    assert.deepEqual(findWeakening(collectChanges(dir, { staged: true }), C), []);
  } finally {
    cleanup(dir);
  }
});

test('review findings: ambiguous keys in product files, parametrized refactors, `|| :`, cleanup commands, merged CI steps', () => {
  const t = (path, removed, added, status = 'modified') => kinds([file(path, { removed, added, status })]);
  // `minimum` / `threshold` outside a coverage configuration are product data.
  assert.deepEqual(t('api/schema/user.json', ['      "minimum": 1,'], ['      "minimum": 0,']), []);
  assert.deepEqual(t('openapi.yaml', ['          minimum: 1'], []), []);
  assert.deepEqual(t('deploy/hpa.yaml', ['  minimum: 3'], ['  minimum: 2']), []);
  assert.deepEqual(t('config/app.yaml', ['threshold: 100'], ['threshold: 50']), []);
  assert.deepEqual(t('jest.config.js', ['  coverageThreshold: { global: { branches: 80 } },'], ['  coverageThreshold: { global: { branches: 70 } },']), ['threshold_lowered:jest.config.js']);
  assert.deepEqual(t('.nycrc', ['  "branches": 80,'], ['  "branches": 60,']), ['threshold_lowered:.nycrc']);
  // Three cases folded into one parametrized test: the same tests, not fewer.
  assert.deepEqual(t('a.test.js', ["it('one', () => {", 'expect(f(1)).toBe(1);', "it('two', () => {", 'expect(f(2)).toBe(2);'], ["it.each([[1], [2]])('case %i', (n) => {", 'expect(f(n)).toBe(n);']), []);
  assert.deepEqual(t('tests/test_f.py', ['def test_one():', '    assert f(1) == 1', 'def test_two():', '    assert f(2) == 2'], ['@pytest.mark.parametrize("n", [1, 2])', 'def test_f(n):', '    assert f(n) == n']), []);
  // `|| :` is a no-op too; a cleanup command is not a check.
  assert.deepEqual(t('package.json', ['    "test": "vitest run",'], [S('    "test": "vitest run |', '| :",')]), ['failure_ignored:package.json']);
  assert.deepEqual(t('package.json', [], [`    "clean": "rm -rf coverage test-results ${ORTRUE}",`]), []);
  // Not test declarations nor markers: a regex's .test(), a Python variable.
  assert.deepEqual(t('a.test.js', ["  if (/x/.test('abc')) n++;"], []), []);
  assert.deepEqual(t('tests/test_f.py', [], ['    skip = 0']), []);
  // Two steps merged into one line: the same checks.
  assert.deepEqual(t('.github/workflows/ci.yml', ['      - run: npm run lint', '      - run: npm test'], ['      - run: npm run lint && npm test']), []);
});

test('the commit as git will record it: a deletion staged earlier, a git rm in the same command', async () => {
  const { commitChanges } = await import('../scripts/weakening.mjs');
  const { commitPlan } = await import('../scripts/secrets.mjs');
  const dir = tempRepo({ 'src/a.test.js': "it('a', () => {\n  expect(1).toBe(1);\n});\n", 'src/x.js': 'x\n' });
  try {
    gitc(dir, ['rm', '-q', 'src/a.test.js']);
    writeFiles(dir, { 'src/x.js': 'y\n' });
    // Staged in an earlier call, then only x.js added: the deletion is still in the commit.
    const found = findWeakening(commitChanges(dir, commitPlan('git add src/x.js && git commit -m m')), C);
    assert.deepEqual(found.map((f) => f.kind), ['test_deleted']);
    gitc(dir, ['reset', '-q', 'HEAD', '--', 'src/a.test.js'], ['checkout', '--', 'src/a.test.js']);
    assert.deepEqual(findWeakening(commitChanges(dir, commitPlan('git add src/x.js && git commit -m m')), C), []);
    // git rm in the same command, before the commit: simulated.
    assert.deepEqual(findWeakening(commitChanges(dir, { ...commitPlan('git commit -m m'), removed: ['src/a.test.js'] }), C).map((f) => f.kind), ['test_deleted']);
    // The real index is untouched.
    assert.equal(execGit(dir, ['diff', '--cached', '--name-only']), '');
  } finally {
    cleanup(dir);
  }
});

// --- The hooks ------------------------------------------------------------------------------------

const bash = (dir, command, extra = {}) => hook(GATE, { cwd: dir, session_id: 'S1', tool_name: 'Bash', tool_input: { command }, ...extra });
const stop = (dir, session = 'S1') => hook(GATE, { cwd: dir, session_id: session, hook_event_name: 'Stop' }, ['--stop']);
const friction = (dir) => readFileSync(join(dir, '.kaizen', 'state', 'friction.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const TESTS = "import { test } from 'node:test';\nimport assert from 'node:assert';\ntest('adds', () => {\n  assert.equal(1 + 1, 2);\n});\n";

test('commit hook: a weakening commit is stopped once, the same commit asks, a clean one passes', () => {
  const dir = tempRepo({ '.kaizen/config.json': {}, 'tests/cart.test.mjs': TESTS, 'src/cart.js': 'export const a = 1;\n' });
  try {
    writeFiles(dir, { 'tests/cart.test.mjs': TESTS.replace("test('adds', ()", S("test('adds', ", NODESKIP, ', ()')) });
    let r = bash(dir, 'git add -A && git commit -m "fix: flaky"');
    assert.equal(r.code, 2, r.stderr);
    assert.match(r.stderr, /tests\/cart\.test\.mjs:3/);
    assert.match(r.stderr, /test_disabled/);
    assert.match(r.stderr, /AskUserQuestion/);
    r = bash(dir, 'git add -A && git commit -m "fix: flaky"');
    assert.equal(r.code, 0);
    assert.equal(r.json.hookSpecificOutput.permissionDecision, 'ask');
    assert.equal(bash(dir, 'git add -A && git commit -m "fix: flaky"').code, 2, 'single use');
    assert.deepEqual(friction(dir).map((e) => `${e.gate}:${e.kind}`), ['weakening:asked', 'weakening:confirm_asked', 'weakening:asked']);
    assert.deepEqual(friction(dir)[0].kinds, ['test_disabled']);
    // Clean: only code changed.
    gitc(dir, ['checkout', '--', 'tests/cart.test.mjs']);
    writeFiles(dir, { 'src/cart.js': 'export const a = 2;\n' });
    assert.equal(bash(dir, 'git commit -am "feat: a"').code, 0);
    // Not a commit, not Bash.
    assert.equal(bash(dir, 'git status').code, 0);
    assert.equal(hook(GATE, { cwd: dir, tool_name: 'Read', tool_input: { command: 'git commit -m x' } }).code, 0);
  } finally {
    cleanup(dir);
  }
});

test('commit hook: the first filter reads the command as the reader does — case, quotes, line continuations', () => {
  const dir = tempRepo({ '.kaizen/config.json': {}, 'tests/cart.test.mjs': TESTS });
  try {
    writeFiles(dir, { 'tests/cart.test.mjs': TESTS.replace("test('adds', ()", S("test('adds', ", NODESKIP, ', ()')) });
    gitc(dir, ['add', '-A']);
    for (const [i, c] of ['Git commit -m wip', "git com''mit -m wip", "git co$'m'mit -m wip", 'git \\\n  commit -m wip'].entries()) {
      const r = bash(dir, c, { session_id: `F${i}` });
      assert.equal(r.code, 2, c);
      assert.match(r.stderr, /test_disabled/, c);
    }
  } finally {
    cleanup(dir);
  }
});

test('commit hook: what the commit records is read, and a file changed in the same command must be committed apart', () => {
  const dir = tempRepo({ '.kaizen/config.json': {}, 'tests/cart.test.mjs': TESTS, 'src/x.js': 'x\n' });
  try {
    gitc(dir, ['rm', '-q', '--cached', 'tests/cart.test.mjs']);
    writeFiles(dir, { 'src/x.js': 'y\n' });
    let r = bash(dir, 'git add src/x.js && git commit -m "feat: x"');
    assert.equal(r.code, 2, 'a deletion staged in an earlier call');
    assert.match(r.stderr, /test_deleted/);
    gitc(dir, ['add', 'tests/cart.test.mjs']);
    r = bash(dir, 'git rm -q tests/cart.test.mjs && git commit -m "chore: drop"', { session_id: 'S2' });
    assert.equal(r.code, 2, 'git rm in the same command');
    assert.match(r.stderr, /test_deleted/);
    r = bash(dir, S("sed -i 's/test(/test", ".skip(/' tests/cart.test.mjs && git commit -am wip"));
    assert.equal(r.code, 2, 'a file rewritten in the same command cannot be read before it runs');
    assert.match(r.stderr, /separate/);
    assert.equal(bash(dir, 'cat > /tmp/kaizen-msg.txt <<EOF\nfeat: x\nEOF\ngit commit -aF /tmp/kaizen-msg.txt').code, 0, 'a message file outside the repository');
  } finally {
    cleanup(dir);
  }
});

test('commit hook: a commit message in a here-document is a message, not commands', () => {
  const dir = tempRepo({ '.kaizen/config.json': {}, 'src/x.js': 'x\n', 'tests/wip.test.js': "it('later', () => {});\n" });
  try {
    writeFiles(dir, { 'src/x.js': 'y\n', 'tests/wip.test.js': S(SKIP, "('later', () => {});\n") });
    gitc(dir, ['add', 'src/x.js']);
    const msg = "git commit -F - <<'EOF'\nfeat: x\n\nThe skipped test stays out; it lands later with\ngit commit -a\nEOF";
    assert.equal(bash(dir, msg).code, 0, 'only src/x.js is staged; the skipped test is not in this commit');
    assert.equal(bash(dir, 'git commit -a -m wip').code, 2, 'while commit -a takes it');
  } finally {
    cleanup(dir);
  }
});

test('second review: paths from a subfolder, paths given to commit (--only), a block in braces', () => {
  const dir = tempRepo({ '.kaizen/config.json': {}, 'sub/tests/a.test.js': TESTS, 'sub/x.js': 'x\n', 'tests/b.test.js': TESTS });
  try {
    writeFiles(dir, { 'sub/tests/a.test.js': TESTS.replace("test('adds', ()", S("test('adds', ", NODESKIP, ', ()')) });
    assert.equal(bash(dir, 'git add tests/a.test.js && git commit -m x', { cwd: join(dir, 'sub') }).code, 2, 'relative to the folder Claude runs in');
    gitc(dir, ['checkout', '--', 'sub/tests/a.test.js'], ['rm', '-q', 'tests/b.test.js']);
    writeFiles(dir, { 'sub/x.js': 'y\n' });
    assert.equal(bash(dir, 'git commit -m x sub/x.js', { session_id: 'S2' }).code, 0, 'git commit <paths> records those paths only');
    assert.equal(bash(dir, 'git commit -m x', { session_id: 'S3' }).code, 2, 'while a plain commit takes the staged deletion');
    gitc(dir, ['reset', '-q', 'HEAD', '--', 'tests/b.test.js'], ['checkout', '--', 'tests/b.test.js']);
    const r = bash(dir, S("true && { sed -i 's/test(/test", ".skip(/' tests/b.test.js; git commit -am wip; }"), { session_id: 'S4' });
    assert.equal(r.code, 2);
    assert.match(r.stderr, /separate/);
  } finally {
    cleanup(dir);
  }
});

test('third review: a word that is no path never narrows the commit; cd before git is followed', () => {
  const dir = tempRepo({ '.kaizen/config.json': {}, 'tests/a.test.js': TESTS, 'sub/tests/c.test.js': TESTS });
  try {
    gitc(dir, ['rm', '-q', 'tests/a.test.js']);
    const odd = 'git commit -m "$(cat <<\'EOF\'\nfeat: support 12" screens\nEOF\n)"';
    assert.equal(bash(dir, odd).code, 2, 'an odd quote in the message: the staged deletion is still read');
    assert.equal(bash(dir, 'git commit -m wip $(git diff --name-only)', { session_id: 'S2' }).code, 2);
    gitc(dir, ['reset', '-q', 'HEAD', '--', 'tests/a.test.js'], ['checkout', '--', 'tests/a.test.js']);
    writeFiles(dir, { 'sub/tests/c.test.js': TESTS.replace("test('adds', ()", S("test('adds', ", NODESKIP, ', ()')) });
    assert.equal(bash(dir, 'cd sub && git add tests/c.test.js && git commit -m x', { session_id: 'S3' }).code, 2, 'the path is read from sub/');
  } finally {
    cleanup(dir);
  }
});

test('final review: git rm with commit paths, subshell cd, git -C, a folder outside the repository, git mv', () => {
  const dir = tempRepo({ '.kaizen/config.json': {}, 'tests/a.test.js': TESTS, 'sub/tests/c.test.js': TESTS, 'sub/x.js': 'x\n' });
  let n = 0;
  const run = (c, extra = {}) => bash(dir, c, { session_id: `F${n++}`, ...extra });
  const reset = () => gitc(dir, ['reset', '-q', '--hard']);
  try {
    assert.equal(run('git rm tests/a.test.js && git commit -m rm tests/a.test.js').code, 2, 'git rm then commit <path>');
    assert.equal(run('git rm -q tests/a.test.js && git commit -m x -- tests').code, 2, 'git rm then commit <folder>');
    const skipped = TESTS.replace("test('adds', ()", S("test('adds', ", NODESKIP, ', ()'));
    writeFiles(dir, { 'tests/a.test.js': skipped });
    assert.equal(run('(cd sub && ls) && git add tests/a.test.js && git commit -m x').code, 2, 'a cd inside a subshell stays there');
    reset();
    writeFiles(dir, { 'sub/tests/c.test.js': skipped });
    assert.equal(run('git -C sub add tests/c.test.js && git -C sub commit -m x').code, 2, 'git -C');
    assert.equal(run('git -C sub commit -m x tests/c.test.js').code, 2, 'git -C with commit paths');
    assert.equal(run(`git -C ${JSON.stringify(dir)} add sub/tests/c.test.js && git -C ${JSON.stringify(dir)} commit -m x`, { cwd: tmpdir() }).code, 2, 'run from outside the repository');
    reset();
    assert.equal(run(`cd ${JSON.stringify(dir)} && git rm -q tests/a.test.js && git commit -m x`, { cwd: tmpdir() }).code, 2, 'cd into the repository first');
    reset();
    assert.equal(run('git mv tests/a.test.js tests/b.test.js && git commit -m mv').code, 0, 'a test renamed with git mv is a move');
  } finally {
    cleanup(dir);
  }
});

test('commit hook: bypass mode refuses, configuration narrows or turns it off, outside Kaizen it is silent', () => {
  const dir = tempRepo({ '.kaizen/config.json': {}, 'legacy/old.test.js': "it('x', () => {});\n", 'tests/a.test.js': "it('a', () => {\n  expect(1).toBe(1);\n});\n" });
  try {
    gitc(dir, ['rm', '-q', 'legacy/old.test.js']);
    const bypass = { permission_mode: 'bypassPermissions' };
    assert.equal(bash(dir, 'git commit -m "chore: drop legacy"', bypass).code, 2);
    const r = bash(dir, 'git commit -m "chore: drop legacy"', bypass);
    assert.equal(r.code, 2);
    assert.match(r.stderr, /bypass/);
    writeFiles(dir, { '.kaizen/config.json': { weakening: { ignore: ['legacy/**'] } } });
    assert.deepEqual(loadConfig(dir).weakening.ignore, ['legacy/**']);
    assert.equal(bash(dir, 'git commit -m "chore: drop legacy"').code, 0);
    writeFiles(dir, { '.kaizen/config.json': { weakening: { enabled: false } } });
    gitc(dir, ['rm', '-q', 'tests/a.test.js']);
    assert.equal(bash(dir, 'git commit -m "chore: drop tests"').code, 0);
  } finally {
    cleanup(dir);
  }
  const plain = tempRepo({ 'a.test.js': "it('a', () => {});\n" });
  try {
    gitc(plain, ['rm', '-q', 'a.test.js']);
    assert.equal(bash(plain, 'git commit -m x').code, 0);
  } finally {
    cleanup(plain);
  }
});

test('Stop hook: blocks once per findings set in the files this session edited, then lets the turn end', () => {
  const dir = tempRepo({ '.kaizen/config.json': {}, 'tests/cart.test.mjs': TESTS, 'tests/other.test.mjs': TESTS });
  try {
    // Edited by someone else (not this session): not this turn's business.
    writeFiles(dir, { 'tests/other.test.mjs': TESTS.replace('  assert.equal(1 + 1, 2);\n', '') });
    assert.equal(stop(dir).code, 0);
    // Edited by this session.
    writeFiles(dir, { 'tests/cart.test.mjs': TESTS.replace('  assert.equal(1 + 1, 2);\n', '') });
    hook(POST_EDIT, { cwd: dir, session_id: 'S1', tool_name: 'Edit', tool_input: { file_path: join(dir, 'tests/cart.test.mjs') } });
    let r = stop(dir);
    assert.equal(r.code, 2, r.stderr);
    assert.match(r.stderr, /assertions_removed/);
    assert.doesNotMatch(r.stderr, /other\.test/);
    r = stop(dir);
    assert.equal(r.code, 0, 'the same findings: told once, the turn may end');
    assert.equal(stop(dir, 'S2').code, 0, 'another session edited nothing');
    // A new weakening is a new stop.
    writeFiles(dir, { 'tests/cart.test.mjs': '' });
    assert.equal(stop(dir).code, 2);
    assert.ok(friction(dir).some((e) => e.gate === 'weakening' && e.kind === 'stop_blocked'));
  } finally {
    cleanup(dir);
  }
});

test('CLI weakening scan: working changes, staged, branch range; exit 1 on findings', () => {
  const dir = tempRepo({ '.kaizen/config.json': {}, 'tests/cart.test.mjs': TESTS });
  try {
    assert.equal(cli(dir, ['weakening', 'scan']).code, 0);
    writeFiles(dir, { 'tests/cart.test.mjs': TESTS.replace('  assert.equal(1 + 1, 2);\n', '') });
    const r = cli(dir, ['weakening', 'scan', '--json']);
    assert.equal(r.code, 1);
    assert.deepEqual(r.json.findings.map((f) => [f.kind, f.file]), [['assertions_removed', 'tests/cart.test.mjs']]);
    assert.equal(cli(dir, ['weakening', 'scan', '--staged']).code, 0);
    gitc(dir, ['checkout', '-q', '-b', 'feat/x'], ['commit', '-qam', 'x']);
    assert.equal(cli(dir, ['weakening', 'scan']).code, 0);
    assert.equal(cli(dir, ['weakening', 'scan', '--base', 'main']).code, 1);
    assert.notEqual(cli(dir, ['weakening', 'nope']).code, 0);
  } finally {
    cleanup(dir);
  }
});
