// The Bash reader the gates share (shell.mjs): the first filters before it, reading in linear time, and
// every gate failing closed — blocked, never let through — when a command cannot be read within the budget.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { commitPlan } from '../scripts/secrets.mjs';
import * as shell from '../scripts/shell.mjs';
import { PLUGIN, cleanup, tempRepo } from './helpers.mjs';

const { bashWrites, gitPushes, shellCommands } = shell;
const script = (name) => join(PLUGIN, 'scripts', name);
// A hook run as Claude Code runs it; the timeout keeps a regression from hanging the suite.
function gate(name, dir, command, env = {}) {
  const t = Date.now();
  const r = spawnSync(process.execPath, [script(name)], {
    input: JSON.stringify({ tool_name: 'Bash', cwd: dir, session_id: 'S1', tool_input: { command } }),
    encoding: 'utf8',
    env: { ...process.env, ...env },
    timeout: 30000,
  });
  return { code: r.status, stderr: r.stderr, stdout: r.stdout, ms: Date.now() - t };
}
const friction = (dir) => readFileSync(join(dir, '.kaizen', 'state', 'friction.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const timed = (f) => {
  const t = Date.now();
  const value = f();
  return { value, ms: Date.now() - t };
};

// --- The first filters ------------------------------------------------------------------------------

// Every way of writing a commit the reader recognizes.
const COMMITS = [
  'git commit -m x',
  'Git commit -m x', // macOS and Windows find git whatever its case
  'GIT.exe commit -m x',
  "git com''mit -m x",
  'git com""mit -m x',
  "git co$'m'mit -m x",
  'git c\\ommit -m x',
  '"git" "commit" -m x',
  'git commit \\\n  -m x',
  'git \\\n  commit -m x', // a line continuation inside the command
  'git -C . \\\n  commit -m x',
  'sudo \\\n  git commit -m x',
];

test('first filter: every commit the reader sees reaches the secret and weakening gates', () => {
  assert.equal(typeof shell.mayCommit, 'function', 'shell.mjs exports the first filter the commit gates share');
  for (const c of COMMITS) {
    assert.equal(commitPlan(c).commit, true, `the reader sees a commit in ${JSON.stringify(c)}`);
    assert.equal(shell.mayCommit(c), true, `the first filter lets ${JSON.stringify(c)} through to the reader`);
  }
  for (const c of ['ls -la', 'npm test', 'echo done']) assert.equal(shell.mayCommit(c), false, c);
  // The filter itself stays linear on what it scans.
  assert.ok(timed(() => shell.mayCommit('git '.repeat(200000))).ms < 1000);
});

test('a line continuation joins the words it splits, as bash does', () => {
  assert.deepEqual(shellCommands('git \\\n  commit \\\n  -m "x"')[0].words, ['git', 'commit', '-m', 'x']);
  assert.deepEqual(shellCommands('echo "a\\\nb"')[0].words, ['echo', 'ab'], 'inside double quotes too');
  assert.deepEqual(shellCommands("echo 'a\\\nb'")[0].words, ['echo', 'a\\\nb'], 'not inside single quotes');
  assert.equal(gitPushes('git \\\n  push origin main').length, 1);
  assert.equal(gitPushes('git pu\\\nsh origin main').length, 1);
  assert.deepEqual(commitPlan('git commit \\\n  -m x').paths, [], 'a continuation is no commit path');
});

// --- Reading in linear time ---------------------------------------------------------------------------

test('reading stays linear on long runs of comments, open() calls and path-like words', () => {
  for (const [what, c] of [
    ['a# repeated', `${'a#'.repeat(100000)}\ngit push`],
    ['# repeated', `git push ${'#'.repeat(200000)}`],
  ]) {
    const { value, ms } = timed(() => gitPushes(c));
    assert.equal(value.length, 1, what);
    assert.ok(ms < 1500, `${what}: read in ${ms} ms`);
  }
  for (const [what, c] of [
    ['open( repeated', `node -e "${'open('.repeat(40000)}"`],
    ['a path-like word', `node -e "writeFileSync(x); ${'a'.repeat(200000)}"`],
  ]) {
    const { ms } = timed(() => bashWrites(c, () => true));
    assert.ok(ms < 1500, `${what}: read in ${ms} ms`);
  }
});

// --- Failing closed ---------------------------------------------------------------------------------

// Shapes the reader is slow on (not linear): here-documents that never close, deep unclosed nesting.
const SLOW = {
  heredocs: (tail) => `${'cat <<a\n'.repeat(30000)}${tail}`,
  nesting: (tail) => `${'"$('.repeat(9000)}\n${tail}`,
};

test('the reader stops at its budget: an unreadable command is an error the gates can tell apart', () => {
  assert.equal(typeof shell.armReadBudget, 'function', 'shell.mjs exports armReadBudget');
  try {
    for (const [what, make] of Object.entries(SLOW)) {
      shell.armReadBudget(200);
      const t = Date.now();
      assert.throws(() => commitPlan(make('git commit -m x'), '/tmp'), (err) => err.code === 'KAIZEN_UNREADABLE', what);
      assert.ok(Date.now() - t < 5000, `${what}: stopped after ${Date.now() - t} ms`);
    }
  } finally {
    shell.armReadBudget(Infinity);
  }
  assert.equal(shellCommands('git commit -m x').length, 1, 'disarmed: reading as before');
});

test('fail-closed: past the budget, each of the four Bash gates blocks the command with a clear message', () => {
  const dir = tempRepo({ '.kaizen/config.json': {}, 'README.md': '# app\n' });
  try {
    // A long command that reads in linear time, with a budget of 1 ms: the stop does not depend on a
    // slow shape surviving future fixes.
    const long = (tail) => `${'echo a; '.repeat(200000)}${tail}`;
    const tight = { KAIZEN_READ_BUDGET_MS: '1' };
    for (const [name, gateName, tail] of [
      ['secret-gate.mjs', 'secrets', 'git commit -m x'],
      ['weakening-gate.mjs', 'weakening', 'git commit -m x'],
      ['review-gate.mjs', 'push', 'git push origin main'],
      ['contract-gate.mjs', 'contract', 'rm SPEC.md'],
    ]) {
      const r = gate(name, dir, long(tail), tight);
      assert.equal(r.code, 2, `${name}: blocked (stderr: ${r.stderr.slice(0, 300)})`);
      assert.match(r.stderr, /could not be read within/, name);
      assert.match(r.stderr, /blocked rather than let through/, name);
      assert.ok(friction(dir).some((e) => e.gate === gateName && e.kind === 'unreadable'), `${name}: logged in friction.jsonl`);
    }
    // The environment only lowers the budget: a huge value is the default, and ordinary commands pass.
    for (const name of ['secret-gate.mjs', 'weakening-gate.mjs', 'contract-gate.mjs']) {
      assert.equal(gate(name, dir, 'git commit -m "docs: nothing staged"', { KAIZEN_READ_BUDGET_MS: '999999999' }).code, 0, name);
    }
  } finally {
    cleanup(dir);
  }
});

test('fail-closed: the slow shapes are blocked well within the hooks\' timeouts', () => {
  const dir = tempRepo({ '.kaizen/config.json': {}, 'README.md': '# app\n' });
  try {
    for (const [what, make] of Object.entries(SLOW)) {
      const r = gate('secret-gate.mjs', dir, make('git commit -m x'), { KAIZEN_READ_BUDGET_MS: '300' });
      assert.equal(r.code, 2, `${what}: ${r.stderr.slice(0, 300)}`);
      assert.match(r.stderr, /could not be read within/, what);
      assert.ok(r.ms < 10000, `${what}: answered in ${r.ms} ms`);
    }
  } finally {
    cleanup(dir);
  }
});

// --- case … in inside "$(…)" ----------------------------------------------------------------------------

test('a case pattern inside "$(…)" does not close the substitution', () => {
  assert.equal(gitPushes('x="$(case $a in a) git push;; esac)"').length, 1, 'the command after the pattern is read');
  assert.equal(gitPushes('x="$(case $a in (a) echo;; b) git push;; esac)"').length, 1, 'both pattern forms');
  assert.equal(commitPlan('x="$(case $a in a) git commit -am x;; esac)"').commit, true);
  assert.equal(gitPushes('x="$(case $a in a) echo 1;; esac)"; git push').length, 1, 'and what follows the substitution');
  assert.equal(gitPushes('x="$(echo case a)"; git push').length, 1, 'the word case as an argument is no case');
  assert.equal(gitPushes('x="$(case $a in a) echo "1";; esac)"\ngit push').length, 1);
  // The here-document the limit was about: after the pattern, its body is the body, the next line a command.
  assert.equal(gitPushes('x="$(case $a in a) cat <<EOF;; esac)"\nbody\nEOF\ngit push').length, 1);
  assert.equal(gitPushes('x="$(case $a in a) cat <<EOF\ngit push\nEOF\n;; esac)"').length, 0, 'a body is data');
  assert.equal(gitPushes('x="$(case $a in a) (echo 1);; b) git push;; esac)"').length, 1, 'a subshell in a branch');
  assert.equal(gitPushes('x="$(case $a in a) echo esac;; esac)"; git push').length, 1, 'esac as an argument');
  assert.equal(gitPushes('x="$(case $a in a) echo;; esac; case $b in b) git push;; esac)"').length, 1, 'two cases');
  assert.equal(gitPushes('x="`case $a in a) git push;; esac`"').length, 1, 'backticks');
  assert.equal(gitPushes('x=$(case $a in a) git push;; esac)').length, 1, 'unquoted');
});
