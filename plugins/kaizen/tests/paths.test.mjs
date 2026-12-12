// Paths compared across platforms: the repository root comes from git (real path, long names, `/`
// separators on Windows), the paths a command names come from Claude's folder (a symlink such as macOS'
// /var → /private/var, Windows 8.3 short names, `\`, another case). Simulated here on any OS.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix, win32 } from 'node:path';
import { test } from 'node:test';
import { pathInRepo, planInRepo } from '../scripts/lib.mjs';
import { PLUGIN, cleanup, hook, tempRepo, writeFiles } from './helpers.mjs';

test('pathInRepo: macOS symlinked temp folder', () => {
  const real = (p) => p.replace(/^\/var\//, '/private/var/');
  const root = '/private/var/folders/x/T/kz-1';
  const opts = { path: posix, real };
  assert.equal(pathInRepo(root, '/var/folders/x/T/kz-1/tests/a.test.js', opts), 'tests/a.test.js');
  assert.equal(pathInRepo(root, '/private/var/folders/x/T/kz-1/sub/x.js', opts), 'sub/x.js');
  assert.equal(pathInRepo(root, '/var/folders/x/T/other/a.js', opts), null, 'outside the repository');
  assert.equal(pathInRepo(root, '/var/folders/x/T/kz-1', opts), null, 'the root itself is no file');
});

test('pathInRepo: Windows short names, separators, case and drives', () => {
  const real = (p) => p.replace(/RUNNER~1/i, 'runneradmin');
  const root = 'C:/Users/runneradmin/AppData/Local/Temp/kz-1';
  const opts = { path: win32, real };
  assert.equal(pathInRepo(root, 'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\kz-1\\tests\\a.test.js', opts), 'tests/a.test.js');
  assert.equal(pathInRepo(root, 'c:\\users\\runneradmin\\appdata\\local\\temp\\kz-1\\sub\\x.js', opts), 'sub/x.js', 'case');
  assert.equal(pathInRepo(root, 'D:\\kz-1\\tests\\a.test.js', opts), null, 'another drive');
});

test('hooks run from a symlinked folder (macOS tmpdir) still read the commit', () => {
  const S = (...p) => p.join('');
  const TESTS = "import { test } from 'node:test';\nimport assert from 'node:assert';\ntest('adds', () => {\n  assert.equal(1 + 1, 2);\n});\n";
  const dir = tempRepo({ '.kaizen/config.json': {}, 'tests/a.test.js': TESTS, 'sub/tests/c.test.js': TESTS });
  const link = mkdtempSync(join(tmpdir(), 'kz-link-'));
  const via = join(link, 'repo');
  symlinkSync(dir, via, 'dir');
  const run = (command, session) => hook(join(PLUGIN, 'scripts', 'weakening-gate.mjs'), { cwd: via, session_id: session, tool_name: 'Bash', tool_input: { command } });
  try {
    assert.equal(run('git rm -q tests/a.test.js && git commit -m x', 'L1').code, 2, 'git rm in the same command');
    assert.equal(run('git rm tests/a.test.js && git commit -m rm tests/a.test.js', 'L2').code, 2, 'with commit paths');
    writeFiles(dir, { 'sub/tests/c.test.js': TESTS.replace("test('adds', ()", S("test('adds', ", '{ sk', 'ip: true }', ', ()')) });
    assert.equal(run('cd sub && git add tests/c.test.js && git commit -m x', 'L3').code, 2, 'cd then git add');
  } finally {
    rmSync(link, { recursive: true, force: true });
    cleanup(dir);
  }
});

test('pathInRepo: a file not written yet, however deep, resolves through its nearest existing folder', () => {
  const dir = tempRepo({ 'sub/a.js': 'a\n' });
  try {
    assert.equal(pathInRepo(dir, join(dir, 'sub', 'new', 'deeper', 'x.js')), 'sub/new/deeper/x.js');
    assert.equal(pathInRepo(dir, join(dir, 'sub', 'a.js')), 'sub/a.js');
    // Thousands of folders deep (a command written to hide what follows): no recursion, a few calls.
    const deep = join(dir, ...Array.from({ length: 100000 }, () => 'a'), 'SPEC.md');
    const t = Date.now();
    assert.equal(pathInRepo(dir, deep), `${'a/'.repeat(100000)}SPEC.md`);
    assert.ok(Date.now() - t < 2000, `resolved in ${Date.now() - t} ms`);
  } finally {
    cleanup(dir);
  }
});

test('the contract gate reads past a path thousands of folders deep', () => {
  const dir = tempRepo({ '.kaizen/config.json': {}, 'SPEC.md': '# Spec\n\n## Success criteria\n\n- [ ] it works\n' });
  try {
    const r = hook(join(PLUGIN, 'scripts', 'contract-gate.mjs'), { cwd: dir, session_id: 'S1', tool_name: 'Bash', tool_input: { command: `rm ${'a/'.repeat(100000)}x; rm SPEC.md` } });
    assert.equal(r.code, 2, r.stderr.slice(0, 200));
    assert.match(r.stderr, /Frozen contract/);
  } finally {
    cleanup(dir);
  }
});

test('planInRepo: a commit plan made repository-relative, paths outside dropped', () => {
  const real = (p) => p.replace(/^\/var\//, '/private/var/');
  const plan = { commit: true, paths: ['/var/r/a.js', '/elsewhere/b.js'], commitPaths: ['/var/r/tests'] };
  plan['only'] = true; // `git commit --only`; assigned apart so the weakening scan does not read node:test's focus option
  assert.deepEqual(planInRepo('/private/var/r', plan, { path: posix, real }), { ...plan, paths: ['a.js'], commitPaths: ['tests'] });
  assert.deepEqual(planInRepo('/private/var/r', { commit: true, paths: [] }, { path: posix, real }), { commit: true, paths: [] });
});
