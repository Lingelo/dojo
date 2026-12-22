// Where Kaizen keeps its state (1.5.0): shared and per-branch state under git's common directory, so a
// disposable worktree no longer takes the measure with it; per-checkout session state under the
// worktree's own git directory; Kaizen ≤ 1.4's `.kaizen/state/` migrated on first use.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { CLI, cleanup, cli, gitc, personaReview, tempRepo, writeFiles } from './helpers.mjs';
import { branchKey, logFriction, readState, stateDirs, stateFile, writeState } from '../scripts/lib.mjs';
import { account } from '../scripts/ledger.mjs';

const CONFIG = { '.kaizen/config.json': { docs_root: 'docs' }, 'src/a.js': 'export const a = 1;\n' };
// Real path of a folder that may not exist yet (macOS: /var → /private/var; git reports the real one).
// The native form, as lib.mjs realPath: only it expands Windows' 8.3 short names (RUNNER~1 → runneradmin).
const real = (p) => (existsSync(p) ? realpathSync.native(p) : join(real(dirname(p)), basename(p)));
const lines = (file) => readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));

// A worktree on a new branch, next to the main clone (factories put them anywhere).
function worktree(main, branch) {
  const dir = join(mkdtempSync(join(tmpdir(), 'kaizen-wt-')), 'wt');
  gitc(main, ['worktree', 'add', '-q', '-b', branch, dir]);
  return dir;
}

function transcript(dir, model = 'claude-sonnet-5-5') {
  const file = join(dir, 'transcript.jsonl');
  writeFiles(dir, { 'transcript.jsonl': `${JSON.stringify({ timestamp: new Date().toISOString(), message: { id: 'm1', model, usage: { input_tokens: 1000, output_tokens: 200 } } })}\n` });
  return file;
}

test('state scopes: shared and branch under the git common dir, worktree under its git dir', () => {
  const main = tempRepo(CONFIG);
  const wt = worktree(main, 'feat/x');
  try {
    const m = stateDirs(main);
    const w = stateDirs(wt);
    assert.equal(real(w.shared), real(m.shared), 'one shared folder for every checkout');
    assert.equal(real(m.shared), real(join(main, '.git', 'kaizen', 'state')));
    assert.ok(real(w.worktree).startsWith(real(join(main, '.git', 'worktrees'))), 'the linked worktree keeps its sessions in git’s own per-worktree folder');
    assert.ok(w.branch.startsWith(join(w.shared, 'branches')), 'the branch folder lives in the shared one');
    assert.equal(stateFile(wt, 'friction.jsonl'), join(w.shared, 'friction.jsonl'));
    assert.equal(stateFile(wt, 'reviews.json'), join(w.branch, 'reviews.json'));
    assert.equal(stateFile(wt, 'gate.json'), join(w.worktree, 'gate.json'));
    assert.equal(existsSync(m.shared), false, 'reading never creates a folder');
  } finally {
    cleanup(main);
    cleanup(join(wt, '..'));
  }
});

test('branch keys are Windows-safe and never shared by two branches', () => {
  const a = branchKey('feat/A<b>|c');
  assert.match(a, /^[A-Za-z0-9._-]+$/);
  assert.notEqual(branchKey('Feat/x'), branchKey('feat/x'), 'case-insensitive file systems');
  assert.notEqual(branchKey('feat/a:b'), branchKey('feat/a?b'), 'two forbidden characters');
  assert.ok(branchKey('x'.repeat(300)).length <= 72);
});

test('friction and cost written in a worktree survive its removal', () => {
  const main = tempRepo(CONFIG);
  const wt = worktree(main, 'feat/SHOP-7-thing');
  try {
    logFriction(wt, { gate: 'push', kind: 'asked', source: 'claude' });
    assert.ok(account(wt, { session_id: 'S1', transcript_path: transcript(join(wt, '..')) }), 'turn charged');
    gitc(main, ['worktree', 'remove', '--force', wt]);
    const events = lines(stateFile(main, 'friction.jsonl'));
    assert.equal(events.length, 1);
    assert.equal(events[0].branch, 'feat/SHOP-7-thing', 'the event says which branch it was logged on');
    const cost = cli(main, ['cost', '--json']).json;
    assert.equal(cost.items.find((i) => i.item === 'SHOP-7')?.tokens, 1200, 'the cost is still read from the main clone');
  } finally {
    cleanup(main);
    cleanup(join(wt, '..'));
  }
});

test('a review recorded in one worktree is seen by the next one on the branch; a contract opened in one stays there', () => {
  const main = tempRepo(CONFIG);
  const a = worktree(main, 'feat/y');
  try {
    writeFiles(a, { 'src/a.js': 'export const a = 2;\n' });
    gitc(a, ['commit', '-qam', 'feat: y']);
    assert.equal(personaReview(a).code, 0);
    const b = worktree(main, 'feat/other');
    try {
      assert.equal(cli(a, ['contract', 'open']).code, 0);
      assert.equal(cli(b, ['contract', 'status']).json.repository, null, 'one factory job does not open another one’s contract');
      assert.equal(cli(a, ['contract', 'status']).json.repository.phase, 'open');
      gitc(main, ['worktree', 'remove', '--force', a]);
      gitc(b, ['checkout', '-q', 'feat/y']);
      const st = cli(b, ['review', 'status']).json;
      assert.equal(st.review?.verdict, 'ready', 'the review belongs to the branch, not to the folder');
      assert.equal(st.push.allowed, true);
    } finally {
      cleanup(join(b, '..'));
    }
  } finally {
    cleanup(main);
    cleanup(join(a, '..'));
  }
});

test('Kaizen ≤ 1.4 state is migrated on first use, nothing lost, the old folder removed', () => {
  const main = tempRepo(CONFIG);
  try {
    const at = new Date().toISOString();
    // Something is already in the new place (a newer Kaizen ran): appended to, not overwritten.
    logFriction(main, { gate: 'secrets', kind: 'refused' });
    writeFiles(main, {
      '.kaizen/state/.gitignore': '*\n',
      '.kaizen/state/friction.jsonl': `${JSON.stringify({ at, gate: 'push', kind: 'asked' })}\n${JSON.stringify({ at, gate: 'quality', kind: 'blocked' })}\n`,
      '.kaizen/state/ledger.jsonl': `${JSON.stringify({ at, item: 'X-1', usage: { input_tokens: 5 } })}\n`,
      '.kaizen/state/reviews.json': { main: { verdict: 'ready', at, tree: 't1' }, 'feat/z': { verdict: 'concerns', at, tree: 't2' } },
      '.kaizen/state/gate.json': { active: true, session: 'S1', since: at, blocks: 1 },
      '.kaizen/state/pr/o-r-1.json': { head: 'abc' },
    });
    const r = cli(main, ['status', '--json']);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(existsSync(join(main, '.kaizen', 'state')), false, 'old folder removed');
    assert.deepEqual(lines(stateFile(main, 'friction.jsonl')).map((e) => e.gate).sort(), ['push', 'quality', 'secrets']);
    assert.equal(lines(stateFile(main, 'ledger.jsonl'))[0].item, 'X-1');
    assert.equal(readState(main, 'reviews.json', {}).main.tree, 't1', 'the main branch’s review in its folder');
    const z = JSON.parse(readFileSync(join(stateDirs(main).shared, 'branches', branchKey('feat/z'), 'reviews.json'), 'utf8'));
    assert.equal(z['feat/z'].verdict, 'concerns', 'each branch’s review in its own folder');
    assert.equal(readState(main, 'gate.json', null).blocks, 1);
    assert.ok(existsSync(join(stateDirs(main).shared, 'pr', 'o-r-1.json')));
  } finally {
    cleanup(main);
  }
});

test('concurrent hooks migrate each old file once', async () => {
  const main = tempRepo(CONFIG);
  try {
    const at = new Date().toISOString();
    const log = Array.from({ length: 2000 }, (_, i) => JSON.stringify({ at, gate: 'push', kind: 'asked', n: i })).join('\n');
    writeFiles(main, { '.kaizen/state/friction.jsonl': `${log}\n` });
    const hourAgo = new Date(Date.now() - 3600 * 1000);
    utimesSync(join(main, '.kaizen', 'state', 'friction.jsonl'), hourAgo, hourAgo);
    const run = () => new Promise((done) => spawn(process.execPath, [CLI, 'status', '--json'], { cwd: main, stdio: 'ignore' }).on('exit', done));
    await Promise.all(Array.from({ length: 6 }, run));
    assert.equal(lines(stateFile(main, 'friction.jsonl')).length, 2000, 'no line duplicated, none lost');
  } finally {
    cleanup(main);
  }
});

test('a live claim on an old file is not taken over: it is dated by its name, not by the file', () => {
  // The race the 1.5.0 review measured, made deterministic: a hook has just claimed a log (a rename keeps
  // the file's mtime, an hour old) and not appended it yet. Another hook must leave it alone, or the log is
  // appended twice.
  const main = tempRepo(CONFIG);
  try {
    const claim = `friction.jsonl.migrating-${Date.now()}-99999-abcd1234`;
    writeFiles(main, { [`.kaizen/state/${claim}`]: `${JSON.stringify({ at: new Date().toISOString(), gate: 'push', kind: 'asked' })}\n` });
    const hourAgo = new Date(Date.now() - 3600 * 1000);
    utimesSync(join(main, '.kaizen', 'state', claim), hourAgo, hourAgo);
    assert.equal(cli(main, ['status', '--json']).code, 0);
    assert.ok(existsSync(join(main, '.kaizen', 'state', claim)), 'the live claim is still its owner’s');
    assert.equal(existsSync(stateFile(main, 'friction.jsonl')), false, 'nothing appended by another hook');
    // Abandoned for more than a minute (by its name): taken over, appended once.
    const stale = `friction.jsonl.migrating-${Date.now() - 120 * 1000}-99999-abcd1234`;
    renameSync(join(main, '.kaizen', 'state', claim), join(main, '.kaizen', 'state', stale));
    assert.equal(cli(main, ['status', '--json']).code, 0);
    assert.equal(lines(stateFile(main, 'friction.jsonl')).length, 1);
    assert.equal(existsSync(join(main, '.kaizen', 'state')), false);
  } finally {
    cleanup(main);
  }
});

test('a state file someone committed is left where it is', () => {
  const main = tempRepo(CONFIG);
  try {
    writeFiles(main, { '.kaizen/state/reviews.json': { main: { verdict: 'ready', at: '2020-01-01T00:00:00Z', tree: 'x' } } });
    gitc(main, ['add', '-f', '.kaizen/state/reviews.json'], ['commit', '-qm', 'chore: a committed state file']);
    assert.equal(cli(main, ['status', '--json']).code, 0);
    assert.ok(existsSync(join(main, '.kaizen', 'state', 'reviews.json')), 'a tracked file is never deleted by the migration');
    assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: main, encoding: 'utf8' }), '');
    assert.equal(readState(main, 'reviews.json', {}).main, undefined, 'and its entries are not imported');
  } finally {
    cleanup(main);
  }
});

test('state.dir moves the shared and branch scopes; KAIZEN_STATE_DIR does it per repository', () => {
  const custom = mkdtempSync(join(tmpdir(), 'kaizen-statedir-'));
  const main = tempRepo({ ...CONFIG, '.kaizen/config.local.json': { state: { dir: custom } } });
  const other = tempRepo(CONFIG);
  const saved = process.env.KAIZEN_STATE_DIR;
  try {
    logFriction(main, { gate: 'push', kind: 'asked' });
    assert.ok(existsSync(join(custom, 'friction.jsonl')), 'state.dir is used as is');
    assert.ok(stateFile(main, 'reviews.json').startsWith(join(custom, 'branches')));
    assert.ok(!stateFile(main, 'gate.json').startsWith(custom), 'session state stays with the checkout');

    const machine = mkdtempSync(join(tmpdir(), 'kaizen-machine-'));
    process.env.KAIZEN_STATE_DIR = machine;
    gitc(other, ['remote', 'add', 'origin', 'https://github.com/acme/shop.git']);
    const dirs = stateDirs(other);
    assert.equal(dirs.shared, join(machine, 'github.com-acme-shop'), 'one sub-folder per repository, named after its origin');
    assert.equal(stateDirs(main).shared, custom, 'the repository’s own state.dir wins over the machine’s variable');
    const local = tempRepo(CONFIG);
    try {
      assert.match(basename(stateDirs(local).shared), new RegExp(`^${basename(local)}-[0-9a-f]{8}$`), 'without origin: the folder name and a hash of its place, never another repository’s of the same name');
    } finally {
      cleanup(local);
    }
    cleanup(machine);
  } finally {
    if (saved === undefined) delete process.env.KAIZEN_STATE_DIR;
    else process.env.KAIZEN_STATE_DIR = saved;
    cleanup(main);
    cleanup(other);
    cleanup(custom);
  }
});

test('a relative state.dir starts from the clone, never from a disposable worktree — a bare clone’s included', () => {
  const src = tempRepo({ ...CONFIG, '.kaizen/config.json': { docs_root: 'docs', state: { dir: 'kz-state' } } });
  const bare = join(mkdtempSync(join(tmpdir(), 'kaizen-bare-')), 'shop.git');
  try {
    gitc(dirname(bare), ['clone', '-q', '--bare', src, bare]);
    const wt = join(dirname(bare), 'job');
    gitc(bare, ['worktree', 'add', '-q', '-b', 'feat/job', wt]);
    assert.equal(real(stateDirs(wt).shared), real(join(bare, 'kz-state')), 'inside the bare clone, which outlives its worktrees');
    const linked = worktree(src, 'feat/linked');
    try {
      assert.equal(real(stateDirs(linked).shared), real(join(src, 'kz-state')), 'beside the main clone');
    } finally {
      cleanup(join(linked, '..'));
    }
  } finally {
    cleanup(src);
    cleanup(dirname(bare));
  }
});

test('state written atomically leaves no temporary file', () => {
  const main = tempRepo(CONFIG);
  try {
    writeState(main, 'reviews.json', { main: { verdict: 'ready' } });
    writeState(main, 'reviews.json', { main: { verdict: 'blocked' } });
    assert.equal(readState(main, 'reviews.json', {}).main.verdict, 'blocked');
    assert.deepEqual(readdirSync(stateDirs(main).branch).filter((f) => f.endsWith('.tmp')), []);
  } finally {
    cleanup(main);
  }
});
