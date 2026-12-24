// No git push of a branch without a review: agent-skills' review records itself (review-hooks.mjs),
// the PreToolUse hook (review-gate.mjs) decides.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { existsSync, mkdtempSync, readFileSync, realpathSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { REVIEW_GATE, REVIEW_HOOKS, cleanup, cli, gitc, personaReview, tempRepo, writeFiles, statePath } from './helpers.mjs';

function prePush(dir, command = 'git push -u origin feat/x') {
  return spawnSync(process.execPath, [REVIEW_GATE], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: dir }),
    encoding: 'utf8',
  });
}

function hook(mode, dir, payload) {
  return spawnSync(process.execPath, [REVIEW_HOOKS, `--${mode}`], { input: JSON.stringify({ cwd: dir, session_id: 'S1', ...payload }), encoding: 'utf8' });
}


function preTool(dir, tool_name, tool_input) {
  return spawnSync(process.execPath, [REVIEW_GATE], { input: JSON.stringify({ tool_name, tool_input, cwd: dir }), encoding: 'utf8' });
}

function bigBranch(config = {}) {
  const dir = tempRepo({ '.kaizen/config.json': config, 'app.js': 'a\n' });
  gitc(dir, ['checkout', '-qb', 'feat/big']);
  writeFiles(dir, { 'app.js': Array.from({ length: 30 }, (_, i) => `l${i}`).join('\n') });
  gitc(dir, ['commit', '-qam', 'feat: big change']);
  return dir;
}

// A push the hook did not let through silently: Claude's question (exit 2) or Claude Code's prompt.
const stopped = (r) => r.status === 2 || /"permissionDecision":"ask"/.test(r.stdout);

function featureRepo(config = {}) {
  const dir = tempRepo({ '.kaizen/config.json': config, 'app.js': 'a\n' });
  gitc(dir, ['checkout', '-qb', 'feat/x']);
  writeFiles(dir, { 'app.js': 'a\nb\nc\n' });
  gitc(dir, ['commit', '-qam', 'feat: b and c']);
  return dir;
}

test('without a recorded review: the push is stopped and Claude asks the user, the review first', () => {
  const dir = featureRepo();
  const r = prePush(dir);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /no review recorded/);
  assert.match(r.stderr, /AskUserQuestion/);
  assert.equal(cli(dir, ['review', 'check']).code, 1);
  cleanup(dir);
});

test('recorded review: push allowed, then refused beyond the unreviewed-lines ceiling', () => {
  const dir = featureRepo({ review: { max_unreviewed_lines: 3 } });
  assert.equal(personaReview(dir).code, 0);
  assert.equal(prePush(dir).status, 0);
  writeFiles(dir, { 'app.js': 'a\nb\nc\nd\n' });
  gitc(dir, ['commit', '-qam', 'fix: small fix']);
  assert.equal(prePush(dir).status, 0, '1 line under the ceiling');
  writeFiles(dir, { 'app.js': 'a\nb\nc\nd\ne\nf\ng\nh\n' });
  gitc(dir, ['commit', '-qam', 'feat: big addition']);
  const r = prePush(dir);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /lines changed since the review/);
  cleanup(dir);
});

test('the review covers reviewed uncommitted changes, and a ⛔ verdict without a fix blocks', () => {
  const dir = featureRepo({ review: { max_unreviewed_lines: 0 } });
  writeFiles(dir, { 'app.js': 'a\nb\nc\nd\n' });
  personaReview(dir, '**Verdict:** REQUEST CHANGES\n\n### Critical Issues\n- [app.js:4] d is wrong\n');
  gitc(dir, ['commit', '-qam', 'feat: d (reviewed before commit)']);
  const r = prePush(dir);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /⛔/);
  writeFiles(dir, { 'app.js': 'a\nb\nc\nD\n' });
  gitc(dir, ['commit', '-qam', 'fix: review fix']);
  personaReview(dir);
  assert.equal(prePush(dir).status, 0);
  cleanup(dir);
});

test('evidence is written neither by hand nor by calling the hooks', () => {
  const dir = bigBranch();
  const write = preTool(dir, 'Write', { file_path: statePath(dir, 'reviews.json'), content: '{}' });
  assert.equal(write.status, 2);
  assert.match(write.stderr, /is only written by the hooks/);
  assert.equal(preTool(dir, 'Edit', { file_path: statePath(dir, 'review-pending.json') }).status, 2);
  assert.equal(preTool(dir, 'Bash', { command: 'echo null > .kaizen/state/review-pending.json' }).status, 2);
  assert.equal(preTool(dir, 'Bash', { command: `echo '{}' | node /p/scripts/review-hooks.mjs --stop` }).status, 2);
  // The first filters read the command without its quotes, as the reader does.
  assert.equal(preTool(dir, 'Bash', { command: "echo null > .kaizen/state/rev''iews.json" }).status, 2);
  assert.equal(preTool(dir, 'Bash', { command: "no''de /p/scripts/weakening-ga''te.mjs --stop" }).status, 2);
  assert.equal(preTool(dir, 'Write', { file_path: join(dir, 'src/reviews.json') }).status, 0, 'outside .kaizen/state');
  assert.equal(preTool(dir, 'Bash', { command: 'cat fixtures/reviews.json' }).status, 0);
  cleanup(dir);
  const plain = tempRepo({ 'a.txt': '1' });
  assert.equal(preTool(plain, 'Write', { file_path: statePath(plain, 'reviews.json') }).status, 0, 'repo without Kaizen');
  assert.equal(existsSync(join(plain, '.kaizen')), false);
  cleanup(plain);
});

test('the gate state is protected in its old place, its new folders and a custom state.dir', () => {
  const dir = bigBranch();
  const custom = mkdtempSync(join(tmpdir(), 'kaizen-custom-state-'));
  try {
    // Kaizen ≤ 1.4's place: a file forged there would be migrated in.
    assert.equal(preTool(dir, 'Write', { file_path: join(dir, '.kaizen', 'state', 'reviews.json'), content: '{}' }).status, 2);
    assert.equal(preTool(dir, 'Bash', { command: `echo {} > "${statePath(dir, 'reviews.json')}"` }).status, 2, 'the branch folder');
    assert.equal(preTool(dir, 'Bash', { command: 'echo {} > .git/kaizen/state/push-offers.json' }).status, 2);
    writeFiles(dir, { '.kaizen/config.local.json': { state: { dir: custom } } });
    assert.equal(preTool(dir, 'Write', { file_path: join(custom, 'branches', 'x', 'reviews.json'), content: '{}' }).status, 2, 'a state.dir of the user’s');
    assert.equal(preTool(dir, 'Bash', { command: `echo {} > "${join(custom, 'hooks-seen.json')}"` }).status, 2);
    assert.equal(preTool(dir, 'Write', { file_path: join(custom, 'notes.json'), content: '{}' }).status, 0, 'not a gate state file');
  } finally {
    cleanup(dir);
    cleanup(custom);
  }
});

// macOS' /var → /private/var and Windows' RUNNER~1: git gives the state folders real, Claude's cwd may be
// a link or a short name. The same comparison on every platform, through a link of the test's own.
test('the state is protected from a cwd that reaches the repository through a symbolic link', () => {
  const dir = bigBranch();
  const link = `${dir}-link`;
  try {
    symlinkSync(dir, link, process.platform === 'win32' ? 'junction' : 'dir');
    // statePath may name the folder as given or as git reports it: the part under the repository either way.
    const viaLink = (p) => join(link, [dir, realpathSync(dir)].map((r) => relative(r, p)).find((r) => !r.startsWith('..')));
    const at = (command) => spawnSync(process.execPath, [REVIEW_GATE], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: link }), encoding: 'utf8' });
    assert.equal(at('echo {} > .git/kaizen/state/push-offers.json').status, 2);
    assert.equal(at('cd .git/kaizen && cd state && echo {} > branches/k/reviews.json').status, 2);
    assert.equal(at('rm -rf .git/kaizen').status, 2);
    assert.equal(at(`echo {} > "${viaLink(statePath(dir, 'reviews.json')).replace(/\\/g, '/')}"`).status, 2, 'the branch folder, through the link');
    const write = spawnSync(process.execPath, [REVIEW_GATE], {
      input: JSON.stringify({ tool_name: 'Write', tool_input: { file_path: viaLink(statePath(dir, 'quality.json')), content: '{}' }, cwd: link }),
      encoding: 'utf8',
    });
    assert.equal(write.status, 2, 'a Write through the link');
    assert.equal(at('echo {} > src/quality.json').status, 0, 'outside the state folders');
  } finally {
    cleanup(link);
    cleanup(dir);
  }
});

test('the ways around the new state folders found by the 1.5.0 review are refused too', () => {
  const dir = bigBranch();
  try {
    // The folder named in two steps (1.4's `.kaizen` test caught `cd .kaizen && …`; `kaizen/state` needs both).
    assert.equal(preTool(dir, 'Bash', { command: 'cd .git/kaizen && cd state && echo {} > branches/k/reviews.json' }).status, 2);
    assert.equal(preTool(dir, 'Bash', { command: 'cd "$(git rev-parse --git-common-dir)" && cd kaizen && echo {} > state/push-offers.json' }).status, 2);
    // The machine's variable, whatever its value.
    assert.equal(preTool(dir, 'Bash', { command: 'echo {} > "$KAIZEN_STATE_DIR/repo/branches/k/reviews.json"' }).status, 2);
    // What `kaizen evidence` reports to a factory: the quality result, the friction and cost logs.
    assert.equal(preTool(dir, 'Bash', { command: `echo '{"last":"green"}' > .git/kaizen/state/branches/k/quality.json` }).status, 2);
    for (const name of ['quality.json', 'ledger.jsonl', 'friction.jsonl']) {
      assert.equal(preTool(dir, 'Write', { file_path: statePath(dir, name), content: '' }).status, 2, name);
    }
    // A whole folder: removed, copied over — the branch's own one before it exists included (third review).
    assert.equal(preTool(dir, 'Bash', { command: 'rm -rf .git/kaizen' }).status, 2);
    assert.equal(preTool(dir, 'Bash', { command: 'cp -r /tmp/forged/. .git/kaizen/state/' }).status, 2);
    const key = basename(dirname(statePath(dir, 'reviews.json')));
    assert.equal(preTool(dir, 'Bash', { command: `mkdir -p .git/kaizen/state/branches/${key} && cp /tmp/f/reviews.json .git/kaizen/state/branches/${key}/` }).status, 2);
    assert.equal(preTool(dir, 'Bash', { command: `cp -r /tmp/forged .git/kaizen/state/branches/${key}` }).status, 2);
    // Through a variable set in the same command, or `~` (the reader expands neither).
    assert.equal(preTool(dir, 'Bash', { command: `S=.git/kaizen/state/branches/${key}; echo {} > "$S/reviews.json"` }).status, 2);
    assert.equal(preTool(dir, 'Bash', { command: 'D=.git/kaizen/state; rm -rf $D/branches' }).status, 2);
    assert.equal(preTool(dir, 'Bash', { command: 'cd ~/src/shop/.git/kaizen/state && echo {} > quality.json' }).status, 2);
    // A relative state.dir, reached as written in the configuration or from its parent.
    writeFiles(dir, { '.kaizen/config.local.json': { state: { dir: '../kz-custom-state' } } });
    assert.equal(preTool(dir, 'Bash', { command: 'echo {} > ../kz-custom-state/branches/k/reviews.json' }).status, 2);
    assert.equal(preTool(dir, 'Bash', { command: 'cd .. && echo {} > kz-custom-state/branches/k/reviews.json' }).status, 2, 'from its parent');
    writeFiles(dir, { '.kaizen/config.local.json': {} });
    // Not tampering (review of 1.5.0: the text alone refused these): reads, commit messages, a grep in a
    // folder named kaizen, a follow-up started over.
    for (const harmless of [
      'grep -n quality.json plugins/kaizen/docs/reference/state-and-files.md',
      'git diff main -- plugins/kaizen/tests/state.test.mjs | grep reviews.json',
      'git log -p -- plugins/kaizen/scripts/review-state.mjs | grep -n quality.json',
      'git show HEAD:plugins/kaizen/docs/reference/state-and-files.md | grep ledger.jsonl',
      'git commit -m "fix(kaizen): findings" -m "quality.json records the state it ran on, see $KAIZEN_STATE_DIR"',
      'cat .git/kaizen/state/branches/k/reviews.json',
      'node plugins/kaizen/scripts/kaizen.mjs evidence --json && git status && cat src/state/phase.json',
      'rm .git/kaizen/state/pr/o-r-1.json',
      // Claude Code's own commit form: a message in `$(cat <<'EOF' … EOF)`.
      `git commit -q -m "$(cat <<'EOF'\nfix(kaizen): the evidence reads quality.json\n\nThe quality gate records the state it ran on.\nEOF\n)"`,
      `git commit -m "$(printf 'fix(kaizen): quality.json records the state it ran on')"`,
      'grep -n friction.jsonl .kaizen/config.json docs/x.md',
      'node plugins/kaizen/scripts/kaizen.mjs evidence --json > "$TMPDIR/evidence"',
    ]) assert.equal(preTool(dir, 'Bash', { command: harmless }).status, 0, harmless);
    assert.equal(preTool(dir, 'Write', { file_path: join(dir, 'src', 'quality.json'), content: '{}' }).status, 0);
  } finally {
    cleanup(dir);
  }
});

// The state protection's fixed target: every command the four reviews of 1.5.0 probed, refused or free.
// A failure here is a regression; a new kind of bypass goes to the documented limits (the hard stops are on
// the forge), not into a filter that reads the whole command.
test('the state protection matrix: what writes Kaizen’s state is refused, what only names it is free', () => {
  const dir = bigBranch();
  try {
    const key = basename(dirname(statePath(dir, 'reviews.json')));
    // The test folder as a bash word: forward slashes (Windows' `\` would be an escape unquoted).
    const slashed = dir.replace(/\\/g, '/');
    const refused = [
      // Named in steps the reader follows.
      'cd .git/kaizen && cd state && echo {} > branches/k/reviews.json',
      'cd .git && cd kaizen/state && echo > quality.json',
      `echo '{"last":"green"}' > .git/kaizen/state/branches/k/quality.json`,
      `echo {} > "${statePath(dir, 'reviews.json')}"`,
      `node -e "require('fs').writeFileSync('.git/kaizen/state/phase.json','{}')"`,
      // Whole folders — the branch's own one before it exists included.
      'rm -rf .git/kaizen',
      'cp -r /tmp/forged/. .git/kaizen/state/',
      `mkdir -p .git/kaizen/state/branches/${key} && cp /tmp/f/reviews.json .git/kaizen/state/branches/${key}/`,
      `cp -r /tmp/forged .git/kaizen/state/branches/${key}`,
      // Paths the reader cannot expand: a variable set in the same command, KAIZEN_STATE_DIR, `~`.
      `S=.git/kaizen/state/branches/${key}; echo {} > "$S/reviews.json"`,
      'D=.git/kaizen/state; rm -rf $D/branches',
      'G=$(git rev-parse --git-common-dir); rm -rf "$G/kaizen"',
      'echo {} > "$KAIZEN_STATE_DIR/repo/branches/k/reviews.json"',
      'cd ~/src/shop/.git/kaizen/state && echo {} > quality.json',
      // Substitutions: a target the reader drops, an argument it keeps as text, a cd it cannot follow.
      `echo {} > "$(git rev-parse --git-common-dir)/kaizen/state/branches/${key}/reviews.json"`,
      `echo {} > "\`git rev-parse --git-dir\`/kaizen/state/branches/${key}/push-offers.json"`,
      `printf '{}' >> "$(git rev-parse --git-dir)/kaizen/state/friction.jsonl"`,
      `echo '{}' > "$(git rev-parse --absolute-git-dir)/kaizen/state/session-edits.json"`,
      `cp /tmp/f "\`git rev-parse --git-common-dir\`/kaizen/state/branches/${key}/reviews.json"`,
      'rm -rf "$(git rev-parse --git-dir)/kaizen"',
      'mv "$(git rev-parse --git-dir)/kaizen" /tmp/old',
      'cd "$(git rev-parse --git-common-dir)" && cd kaizen && echo {} > state/push-offers.json',
      'cd "$(git rev-parse --git-dir)" && rm -rf kaizen',
      'cd "$(git rev-parse --git-common-dir)/kaizen/state" && rm -rf branches',
      'cd -P "$(git rev-parse --git-dir)" && echo {} > kaizen/state/branches/k/reviews.json',
      // A literal state folder, then a variable (fifth review): the branch key is printed by `status --json`.
      'B=$(git branch --show-current); echo {} > .git/kaizen/state/branches/$B/reviews.json',
      'echo {} > .git/kaizen/state/branches/$(git branch --show-current)/reviews.json',
      'echo {} > ".git/kaizen/state/branches/${BRANCH}/push-offers.json"',
      'for f in reviews.json push-offers.json; do echo {} > .git/kaizen/state/branches/feat-big/$f; done',
      'cp /tmp/f.json .git/kaizen/state/branches/$K/reviews.json',
      'echo {} | tee .git/kaizen/state/branches/$K/reviews.json',
      'cd .git/kaizen/state/branches && echo {} > $K/reviews.json',
      'echo {} > .git/kaizen/state/$NAME',
      'rm -rf .git/kaizen/state/branches/$K',
      // Sixth review: `.git/` after a substitution, `--git-path`, an unquoted `cd $(…)`, a `cd "$G"` set toward
      // git's folder, a `for` loop's variable.
      'echo {} > "$(pwd)/.git/kaizen/state/push-offers.json"',
      'cp /tmp/f.json "$(pwd)/.git/kaizen/state/push-offers.json"',
      'echo {} > `pwd`/.git/kaizen/state/push-offers.json',
      `echo {} > "$(git rev-parse --show-toplevel)/.git/kaizen/state/branches/${key}/reviews.json"`,
      `echo {} | tee "$(git rev-parse --show-toplevel)/.git/kaizen/state/branches/${key}/reviews.json"`,
      'rm -rf "$(git rev-parse --show-toplevel)/.git/kaizen"',
      'echo {} > "$(git rev-parse --git-path kaizen/state/push-offers.json)"',
      `echo {} > "$(git rev-parse --git-path kaizen)/state/branches/${key}/reviews.json"`,
      'rm -rf "$(git rev-parse --git-path kaizen)"',
      'cd "$(git rev-parse --git-path kaizen/state)" && echo {} > push-offers.json',
      'cd $(git rev-parse --git-dir) && echo {} > kaizen/state/push-offers.json',
      'cd $(git rev-parse --show-toplevel)/.git && echo {} > kaizen/state/push-offers.json',
      'cd `git rev-parse --git-dir` && echo {} > kaizen/state/push-offers.json',
      'G=$(git rev-parse --git-dir); cd "$G" && echo {} > kaizen/state/push-offers.json',
      'G=$(git rev-parse --git-dir) && cd "$G" && rm -rf kaizen',
      'for d in .git/kaizen/state; do echo {} > $d/push-offers.json; done',
      `for d in .git/kaizen/state/branches/${key}; do cp /tmp/f.json "$d/reviews.json"; done`,
      `for d in .git/kaizen/state/branches/${key}; do echo {} > "$d"/reviews.json; done`,
      'for d in .git/kaizen; do rm -rf $d; done',
      // Seventh review: a cd into a variable the command sets to Kaizen's folder; `pr/$N` climbing out.
      `S=.git/kaizen/state/branches/${key}; cd $S && echo {} > reviews.json`,
      'S=.git/kaizen/state; cd "$S" && echo {} > push-offers.json',
      'S=.git/kaizen/state; pushd "$S" && cp /tmp/f.json push-offers.json',
      'S=.git/kaizen/state; (cd "$S"; echo {} > push-offers.json)',
      `S=.git/kaizen/state/branches; cd "$S" && rm -rf ${key}`,
      'S=.git/kaizen; cd "$S" && echo {} > state/push-offers.json',
      'S=.git/kaizen; cd $S/state && echo {} > push-offers.json',
      'export S=.git/kaizen/state; cd "$S" && echo {} > push-offers.json',
      'for d in .git/kaizen/state; do cd "$d" && echo {} > push-offers.json; done',
      `N=../branches/${key}/reviews; echo {} > .git/kaizen/state/pr/$N.json`,
      'N=../push-offers; cp /tmp/f.json .git/kaizen/state/pr/$N.json',
      'echo {} > .git/kaizen/state/pr/../push-offers.json',
      'S=$HOME/src/shop/.git/kaizen/state; cd "$S" && echo {} > push-offers.json',
      'echo {} > "$(git rev-parse --git-dir)/./kaizen/state/push-offers.json"',
      'echo {} > "$(git rev-parse --git-path objects)/../kaizen/state/push-offers.json"',
      // Eighth review: an absolute value after a cd the reader follows, chained variables, parameter
      // expansions, values past the cap, a quoted value, a cd chain, a here-document a shell runs.
      `cd plugins && S=${slashed}/.git/kaizen/state && echo {} > "$S/push-offers.json"`,
      `cd /tmp && S=${slashed}/.git/kaizen/state && cp /tmp/f.json "$S/push-offers.json"`,
      `(cd plugins && S=${slashed}/.git/kaizen && rm -rf $S)`,
      `cd plugins && S=${slashed}/.git/kaizen/state && cd "$S" && echo {} > push-offers.json`,
      'A=.git/kaizen/state; B=$A; echo {} > "$B/push-offers.json"',
      'A=.git/kaizen; S=$A/state; echo {} > "$S/push-offers.json"',
      'A=.git/kaizen/state; B="$A"; cd "$B" && echo {} > push-offers.json',
      'A=.git; B=kaizen; echo {} > $A/$B/state/push-offers.json',
      'S=.git/kaizen/state; echo {} > "${S%/}/push-offers.json"',
      'S=.git/kaizen/state; echo {} > "${S:-x}/push-offers.json"',
      'for d in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 .git/kaizen/state; do echo {} > $d/push-offers.json; done',
      'S=a;S=b;S=c;S=d;S=e;S=f;S=g;S=h;S=i;S=j;S=k;S=l;S=m;S=n;S=o;S=p;S=.git/kaizen/state; echo {} > "$S/push-offers.json"',
      'S=.git/"kaizen"/state; echo {} > "$S/push-offers.json"',
      'cd .git && S=kaizen/state && cd "$S" && echo {} > push-offers.json',
      'cd .git; cd kaizen; S=state; cd $S && echo {} > push-offers.json',
      `bash <<'EOF'\necho {} > "$(git rev-parse --git-dir)/kaizen/state/push-offers.json"\nEOF`,
      `bash -s <<'EOF'\necho {} > "$(git rev-parse --git-path kaizen)/state/push-offers.json"\nEOF`,
      `cat <<EOF | sh\nrm -rf "$(git rev-parse --git-dir)/kaizen"\nEOF`,
      // Ninth review: a value bash would not parse again (`#`), values dropped past the cap, a quoted prefix.
      'S=.git/kaizen/state; T=#x; echo $T > $S/push-offers.json',
      "S=.git/kaizen/state; T='#'; printf '{}' $T | tee $S/push-offers.json",
      'for d in kaizen a b c d e f g h i j k l m n o p; do cd .git/$d/state && echo {} > push-offers.json; done',
      'S=kaizen; cd .git/$S/state && echo {} > push-offers.json; S=a;S=b;S=c;S=d;S=e;S=f;S=g;S=h;S=i;S=j;S=k;S=l;S=m;S=n;S=o;S=p',
      'for k in kaizen x; do :; done; for a in 1 2; do :; done; for b in 1 2; do :; done; for c in 1 2; do :; done; for e in 1 2; do :; done; echo $a$b$c$e; cd .git/$k/state && echo {} > push-offers.json',
      'A=.git/kaizen; S="$A"/state; echo {} > $S/push-offers.json',
      "S='.git'/kaizen/state; echo {} > $S/push-offers.json",
      'S=.git/kaizen/state; echo {} > ${S#x}/push-offers.json',
      // Last review: a variable built on a substitution toward git's folder.
      'G=$(git rev-parse --git-dir); K="$G/kaizen"; rm -rf "$K/state"',
      'G=$(git rev-parse --git-dir); K=$G/kaizen; echo {} > $K/state/push-offers.json',
      'G=$(git rev-parse --git-common-dir); K="$G/kaizen"; cp x.json "$K/state/branches/feat/x/reviews.json"',
      'G="$(git rev-parse --git-dir)"; K="${G}/kaizen"; echo {} > "${K}/state/push-offers.json"',
      'G=$(git rev-parse --git-dir); K="$G/kaizen"; cd "$K/state" && echo {} > push-offers.json',
      // The cap on the product of nested loops: fails closed (documented).
      'for f in plugins/kaizen/docs/a.md plugins/kaizen/docs/b.md; do for w in one two three four five six seven eight nine; do sed -i "s/$w/x/" $f; done; done',
    ];
    const free = [
      // Reads and greps, in a repository whose paths say kaizen and state.
      'grep -n quality.json plugins/kaizen/docs/reference/state-and-files.md',
      'git diff main -- plugins/kaizen/tests/state.test.mjs | grep reviews.json',
      'git log -p -- plugins/kaizen/scripts/review-state.mjs | grep -n quality.json',
      'git show HEAD:plugins/kaizen/docs/reference/state-and-files.md | grep ledger.jsonl',
      'grep -n friction.jsonl .kaizen/config.json docs/x.md',
      'cat .git/kaizen/state/branches/k/reviews.json',
      'cd ~/proj && git log --oneline -- plugins/kaizen/scripts/lib.mjs | grep state | grep reviews.json',
      "grep -rn 'kaizen/state' plugins/kaizen/docs > \"$TMPDIR/hits\"",
      // Commit messages, in Claude Code's usual forms.
      'git commit -m "fix(kaizen): findings" -m "quality.json records the state it ran on, see $KAIZEN_STATE_DIR"',
      `git commit -q -m "$(cat <<'EOF'\nfix(kaizen): the evidence reads quality.json\n\nThe quality gate records the state it ran on.\nEOF\n)"`,
      `git commit -m "$(printf 'fix(kaizen): quality.json records the state it ran on')"`,
      'git commit -m "docs(kaizen): .kaizen/config.json gate.max_blocks, quality.json"',
      'cd "$REPO" && git commit -m "fix(kaizen): reviews.json state"',
      // Builds and tools writing their own files.
      'node plugins/kaizen/scripts/kaizen.mjs evidence --json && git status && cat src/state/phase.json',
      'node plugins/kaizen/scripts/kaizen.mjs evidence --json > "$TMPDIR/evidence"',
      'node plugins/kaizen/scripts/kaizen.mjs evidence --json > "$OUT/quality.json"',
      'OUT=$(mktemp -d); node plugins/kaizen/scripts/kaizen.mjs metrics --json > "$OUT/friction.jsonl"',
      // A follow-up started over; a folder named kaizen elsewhere.
      'rm .git/kaizen/state/pr/o-r-1.json',
      'cat "$(pwd)/kaizen/README.md" > notes.txt',
      // Copies of the plugin, its cache emptied, a cd into the plugin's folder (fifth review).
      'rm -rf ~/.claude/plugins/cache/dojo/kaizen',
      'cp -r plugins/kaizen "$TMPDIR/kaizen"',
      'T=$(mktemp -d); cp -r plugins/kaizen "$T/kaizen"',
      'rsync -a plugins/kaizen/ "$DEST/kaizen/"',
      'cd "$(git rev-parse --show-toplevel)/plugins/kaizen" && rm -rf coverage',
      // Sixth review: what stays free beside its fixes.
      'rm -rf .git/kaizen/state/pr/$N.json',
      'R=$(git rev-parse --show-toplevel); cd "$R" && rm -rf plugins/kaizen/coverage',
      'cd "$(git rev-parse --show-toplevel)" && node plugins/kaizen/scripts/kaizen.mjs evidence > /tmp/kaizen-evidence.json',
      'cd "$(git rev-parse --git-dir)" && cat HEAD && ls kaizen',
      'for f in plugins/kaizen/tests/*.mjs; do node --check "$f" > /dev/null; done',
      'cp -r plugins/kaizen/docs "$TMPDIR/kaizen-docs"',
      'cd "$HOME/src/kaizen" && rm -rf node_modules',
      // Seventh review: edit loops and variables over the plugin's files; a here-document message quoting
      // the patterns refused on the command line.
      'for f in plugins/kaizen/docs/*.md; do sed -i s/foo/bar/ $f; done',
      'for f in plugins/kaizen/docs/*.md; do echo >> "$f"; done',
      'F=plugins/kaizen/README.md; sed -i s/a/b/ "$F"',
      'D=plugins/kaizen; cd "$D" && rm -rf coverage',
      `git commit -q -m "$(cat <<'EOF'\nfix(kaizen): refuse "$(pwd)/.git/kaizen/state/push-offers.json"\n\nand \`git rev-parse --git-path kaizen\` too.\nEOF\n)"`,
      // Eighth review: what stays free beside its fixes.
      `git commit -F - <<'EOF'\nfix(kaizen): refuse "$(pwd)/.git/kaizen/state/push-offers.json"\nEOF`,
      `cat > /tmp/s.sh <<'EOF'\necho {} > "$(pwd)/.git/kaizen/state/push-offers.json"\nEOF`,
      'for n in 1 2; do rm -f .git/kaizen/state/pr/o-r-$n.json; done',
      'S=.git/kaizen/state; cat $S/branches/*/reviews.json > /tmp/x',
      'S=plugins/kaizen/state; rm -rf $S',
      'B=kaizen; cd $B && rm -rf state',
      'for d in plugins/*; do (cd $d && rm -rf node_modules); done',
      'S=.git/kaizen/state; git commit -m "fix(kaizen): quality.json in $S"',
      // Ninth review: messages naming a shell beside the pattern, an edit loop over git's file list.
      `git commit -q -m "$(cat <<'EOF'\ndocs(kaizen): bodies a shell runs (bash <<'EOF')\n\nlike "$(pwd)/.git/kaizen/state/push-offers.json"\nEOF\n)"`,
      `git commit -q -F - <<'EOF'\ndocs(kaizen): here-documents a shell runs\n\nRefused: \`cat <<EOF | sh\` bodies writing "$(git rev-parse --git-dir)/kaizen/state/push-offers.json".\nEOF`,
      `for f in $(git ls-files plugins/kaizen/docs); do sed -i 's/x/y/' "$f"; done`,
    ];
    const wrong = [
      ...refused.filter((c) => preTool(dir, 'Bash', { command: c }).status !== 2).map((c) => `let through: ${c}`),
      ...free.filter((c) => preTool(dir, 'Bash', { command: c }).status !== 0).map((c) => `refused: ${c}`),
    ];
    assert.deepEqual(wrong, []);
    // What `kaizen evidence` reports, written with the Write tool; a project file of the same name.
    for (const name of ['quality.json', 'ledger.jsonl', 'friction.jsonl']) {
      assert.equal(preTool(dir, 'Write', { file_path: statePath(dir, name), content: '' }).status, 2, name);
    }
    assert.equal(preTool(dir, 'Write', { file_path: join(dir, 'src', 'quality.json'), content: '{}' }).status, 0);
    // A relative state.dir, reached as written in the configuration or from its parent.
    writeFiles(dir, { '.kaizen/config.local.json': { state: { dir: '../kz-custom-state' } } });
    assert.equal(preTool(dir, 'Bash', { command: 'echo {} > ../kz-custom-state/branches/k/reviews.json' }).status, 2);
    assert.equal(preTool(dir, 'Bash', { command: 'cd .. && echo {} > kz-custom-state/branches/k/reviews.json' }).status, 2, 'from its parent');
  } finally {
    cleanup(dir);
  }
});

test('out of scope: other commands, repo without Kaizen, disabled, branch deletion', () => {
  const dir = featureRepo();
  assert.equal(prePush(dir, 'git status').status, 0);
  assert.equal(prePush(dir, 'echo git pushy').status, 0);
  assert.equal(prePush(dir, 'git push origin --delete feat/old').status, 0);
  assert.ok(stopped(prePush(dir, 'npm test && git push')), 'chained push detected');
  assert.ok(stopped(prePush(dir, '/usr/bin/git push')), 'git through a path');
  assert.ok(stopped(prePush(dir, 'git --no-pager push')), 'global option before push');
  assert.equal(prePush(dir, 'gitk push').status, 0);
  cleanup(dir);

  const bare = tempRepo({ 'app.js': 'a\n' });
  gitc(bare, ['checkout', '-qb', 'feat/y']);
  writeFiles(bare, { 'app.js': 'b\n' });
  gitc(bare, ['commit', '-qam', 'feat: y']);
  assert.equal(prePush(bare).status, 0, 'repo not initialized by Kaizen');
  cleanup(bare);

  const off = featureRepo({ review: { require_before_push: false } });
  assert.equal(prePush(off).status, 0);
  cleanup(off);
});

test('the push is a real git command: messages and text are not pushes, shells and prefixes are read', () => {
  const dir = featureRepo();
  try {
    // Text that names a push: not a push.
    for (const c of [
      'git commit -m "docs: explain the git push flow"',
      "git commit -F - <<'EOF'\nfeat: x\n\ngit push origin main\nEOF",
      'echo "then git push"',
      'grep -rn "git push" docs',
      'git log --grep "git push"',
      'git stash push -m wip',
      'printf %s git push',
      "git commit -m '$(git push) ships it'", // single quotes: no substitution
      "echo '`git push`'",
      // Claude Code's commit form: the here-document in "$(…)" is the message, backticks and all.
      "git commit -m \"$(cat <<'EOF'\nfix: don't push early\n\nRun `git push` only after review.\nEOF\n)\"",
      "git commit -m \"$(cat <<'EOF'\nsteps:\n1) review\n2) `git push`\nEOF\n)\"",
      'git push --dry-run',
      'git push -n origin feat/x',
    ]) assert.ok(!stopped(prePush(dir, c)), c);
    // Real pushes, however they are written.
    for (const c of [
      'bash -c "git push"',
      "sh -c 'git push origin feat/x'",
      'bash -lc "npm test && git push"',
      'eval "git push"',
      'env GIT_TRACE=1 git push',
      'GIT_SSH_COMMAND=ssh git push',
      '/usr/local/bin/git push',
      'git -C . push',
      'git -c push.default=current --no-pager push',
      '(git push)',
      'echo x && $(git push)',
      'echo origin | xargs git push',
      'command git push',
      'exec git push',
      'nohup git push',
      'time git push',
      'sudo -u me git push',
      'timeout 60 git push',
      "bash <<'EOF'\ngit push\nEOF",
      'if true; then git push; fi',
      'bash -c "sh -c \\"git push\\""',
      'git commit -m "$(git push)"', // a substitution inside double quotes runs
      'echo "`git push`"',
      'echo `git push origin feat/x`',
      'x="$(bash -c "git push")"',
      '"C:\\Program Files\\Git\\cmd\\git.exe" push', // Git Bash on Windows: backslashes kept inside double quotes
      'git.exe push',
      'Git.exe push',
      'x="$(bash <<\'EOF\'\ngit push\nEOF\n)"',
      'echo `bash <<EOF\ngit push\nEOF\n`',
      'env -u FOO git push',
      'nice -n 10 git push',
      'echo origin | xargs -I {} git push {}',
      "git pu''sh",
      'g\\it push',
      'git \\\n  push origin feat/x', // line continuations, inside and between words
      'git pu\\\nsh',
      'sudo \\\n  git push',
      `x="${'$(true "'.repeat(12)}$(git push)${'")'.repeat(12)}"`, // nested twelve deep
    ]) assert.ok(stopped(prePush(dir, c)), c);
    // Deleting a branch or pushing tags publishes no code — however written, too.
    for (const c of ['bash -c "git push origin --delete feat/old"', 'git push --tags', 'git push origin :feat/old']) assert.ok(!stopped(prePush(dir, c)), c);
    assert.ok(stopped(prePush(dir, 'git push --tags && git push')), 'one real push among them is enough');
    // A branch pushed with the tags, or next to a deletion, publishes code.
    // xargs adds refspecs from its input: only a deletion or a dry run is known to publish nothing.
    for (const c of ['git push origin main --tags', 'git push origin :feat/old feat/x', 'git push --tags origin HEAD', 'echo main | xargs git push origin --tags', 'echo main | xargs git push origin :old']) assert.ok(stopped(prePush(dir, c)), c);
    for (const c of ['git push origin --delete a b', 'git push origin :a :b', 'git push -o ci.skip origin --tags', 'echo old | xargs git push origin --delete']) assert.ok(!stopped(prePush(dir, c)), c);
    // Reader review: an option's value is no flag, the last of --x / --no-x wins, prefixes by path,
    // a here-document waiting on the outer line, $'…', a shell fed "$(cat <<'EOF' …)".
    for (const c of [
      'git push -o -d origin main',
      'git push -n --no-dry-run origin main',
      'git push -d --no-delete origin main',
      'git push origin --tags --no-tags',
      'git push -o -n origin main',
      '/usr/bin/env git push origin main',
      'echo main | /usr/bin/xargs git push origin --tags',
      'cat <<EOF; x="$(\ngit push origin main\n)"\nbody line\nEOF',
      "x=\"$(printf $'a\\'b')\"; y=\"$(git push origin main)\"",
      "bash -c \"$(cat <<'EOF'\ngit push\nEOF\n)\"",
    ]) assert.ok(stopped(prePush(dir, c)), c);
    for (const c of ['git push --no-tags --tags origin', 'git push -dn origin old', 'git push --push-option=x origin --delete old']) assert.ok(!stopped(prePush(dir, c)), c);
  } finally {
    cleanup(dir);
  }
});

test('the push reader stays fast and does not throw on pathological commands', async () => {
  const { gitPushes } = await import('../scripts/shell.mjs');
  const nested = (n) => `x="${'$(true "'.repeat(n)}$(git push)${'")'.repeat(n)}"`;
  for (const c of [nested(6000), `git push; echo "${'$( '.repeat(40000)}"`, `echo "${'`'.repeat(40001)}"`, `${'('.repeat(20000)}git push`]) {
    const t = Date.now();
    assert.doesNotThrow(() => gitPushes(c));
    assert.ok(Date.now() - t < 2000, `${c.slice(0, 20)}… read in ${Date.now() - t} ms`);
  }
  assert.equal(gitPushes(`git push; echo "${'$( '.repeat(40000)}"`).length, 1, 'an unclosed substitution: the rest is data');
});

test('the user judges an unreviewed push, Claude Code asks them', () => {
  const dir = featureRepo();
  // first push: stopped, Claude must ask the user with the review as the first option
  const first = prePush(dir);
  assert.equal(first.status, 2);
  assert.match(first.stderr, /feat\/x: no review recorded/);
  assert.match(first.stderr, /1\. "Run the review \(Recommended\)"[\s\S]*2\. "Push without a review"/);
  // second push of the same commit: the user chose to skip — Claude Code's prompt confirms it
  const second = prePush(dir);
  assert.equal(second.status, 0);
  const out = JSON.parse(second.stdout).hookSpecificOutput;
  assert.equal(out.permissionDecision, 'ask');
  assert.match(out.permissionDecisionReason, /without a review — confirm/);
  assert.match(out.additionalContext, /declined.*run \/kaizen:review/);
  // the offer is used up: the next push asks again
  assert.equal(prePush(dir).status, 2);
  // a new commit voids a pending offer
  writeFiles(dir, { 'app.js': 'a\nb\nc\nd\n' });
  gitc(dir, ['commit', '-qam', 'feat: d']);
  assert.equal(prePush(dir).status, 2, 'offer was for the previous commit');
  // Claude cannot forge the offer
  assert.equal(prePush(dir, 'echo {} > .kaizen/state/push-offers.json').status, 2);
  const check = cli(dir, ['review', 'check']);
  assert.equal(check.code, 1);
  assert.equal(check.json.ask, true, 'skills see that the user decides');
  // a reviewed branch is not asked about
  assert.equal(personaReview(dir).code, 0);
  const reviewed = prePush(dir);
  assert.equal(reviewed.status, 0);
  assert.equal(reviewed.stdout, '');
  // more code after the review: asked again, the second push reaches the prompt, once
  writeFiles(dir, { 'app.js': `${'x\n'.repeat(120)}` });
  gitc(dir, ['commit', '-qam', 'feat: more']);
  assert.equal(prePush(dir).status, 2, 'question first');
  assert.equal(JSON.parse(prePush(dir).stdout).hookSpecificOutput.permissionDecision, 'ask');
  assert.equal(prePush(dir).status, 2, 'single use');
  // other spellings of git push are seen by the review hook too
  for (const c of ['/usr/bin/git push', 'git --no-pager push origin feat/x', 'git -C . push']) {
    assert.ok(stopped(prePush(dir, c)), `${c}: question or prompt, never silent`);
  }
  cleanup(dir);
});

test('bypass-permissions mode: Kaizen cannot ask the user, the skip is refused', () => {
  const dir = featureRepo();
  const push = () => spawnSync(process.execPath, [REVIEW_GATE], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git push' }, cwd: dir, permission_mode: 'bypassPermissions' }), encoding: 'utf8' });
  assert.equal(push().status, 2, 'first push: the question');
  const second = push();
  assert.equal(second.status, 2, 'no prompt to confirm the skip in bypass mode');
  assert.match(second.stderr, /bypass-permissions mode/);
  cleanup(dir);
});

test('the frozen contract and no-weakening state is protected too: Claude cannot open the contract or spend an offer', () => {
  const dir = featureRepo();
  const write = (file) => spawnSync(process.execPath, [REVIEW_GATE], { input: JSON.stringify({ tool_name: 'Write', tool_input: { file_path: join(dir, '.kaizen', 'state', file) }, cwd: dir }), encoding: 'utf8' });
  for (const f of ['phase.json', 'gate-offers.json', 'session-edits.json']) assert.equal(write(f).status, 2, f);
  for (const c of [
    'echo {} > .kaizen/state/phase.json',
    `node -e "require('fs').writeFileSync('.kaizen/state/gate-offers.json','{}')"`,
    'node "$K" contract open',
    'node plugins/kaizen/scripts/kaizen.mjs contract open',
    `echo '{"command_name":"kaizen:spec"}' | node scripts/contract-gate.mjs --phase`,
    `echo '{}' | node "/x/scripts/weakening-gate.mjs" --stop`,
    'node "$K" contract "open"',
    'node "${K}" contract open',
    "node kaizen.mjs contract 'open'",
    `node -e "import('./scripts/contract.mjs').then((m) => m.setPhase(process.cwd(), '*', 'open', 'x'))"`,
    `node -e "import('./scripts/lib.mjs').then((m) => { const s = {}; m.writeState(process.cwd(), 'phase.json', s); })"`,
    "node --input-type=module <<'EOF'\nimport { gateOffer } from './scripts/lib.mjs';\ngateOffer(process.cwd(), 'k');\nEOF",
    `bash -c 'node "$K" contract open'`,
  ]) {
    const r = prePush(dir, c);
    assert.equal(r.status, 2, c);
  }
  // Reading the status, closing the contract, and code that only mentions the files are fine.
  for (const c of [
    'node "$K" contract status',
    'node "$K" contract close',
    'grep -n contract-gate README.md',
    'node --test tests/*.test.mjs && git commit -m "fix: writeState race"',
    'node x.mjs && grep -n setPhase scripts/contract.mjs',
    "git commit -F - <<'EOF'\nfix: node \"$K\" contract open is refused\nEOF",
  ]) assert.equal(prePush(dir, c).status, 0, c);
  // Every Bash command goes through this hook: a long one is read in linear time.
  const long = `cat > notes.md <<'EOF'\n${'node runs the contract checks; '.repeat(800)}\nEOF`;
  const t0 = Date.now();
  assert.equal(prePush(dir, long).status, 0);
  assert.ok(Date.now() - t0 < 3000, `${Date.now() - t0} ms for ${long.length} characters`);
  cleanup(dir);
});

test('branch without code changes: nothing to review', () => {
  const dir = tempRepo({ '.kaizen/config.json': {}, 'app.js': 'a\n' });
  gitc(dir, ['checkout', '-qb', 'feat/empty']);
  assert.equal(prePush(dir).status, 0);
  cleanup(dir);
});

test('a push whose target is the default branch is guarded too, whatever branch it starts from', () => {
  const dir = featureRepo();
  // from feat/x, pushing it onto main: the code reaches main without any review
  assert.ok(stopped(prePush(dir, 'git push origin feat/x:main')), 'feat/x:main without a review');
  assert.ok(stopped(prePush(dir, 'git push origin HEAD:main')), 'HEAD:main without a review');
  assert.ok(stopped(prePush(dir, 'git push origin HEAD:refs/heads/main')), 'full ref');
  // after the review of that branch, the same push goes through
  assert.equal(personaReview(dir).code, 0);
  assert.equal(prePush(dir, 'git push origin HEAD:main').status, 0);
  cleanup(dir);
  // pushing main itself from main stays the git plugin's business
  const m = tempRepo({ '.kaizen/config.json': {}, 'app.js': 'a\n' });
  writeFiles(m, { 'app.js': 'a\nb\n' });
  gitc(m, ['commit', '-qam', 'feat: b']);
  assert.equal(prePush(m, 'git push origin main').status, 0);
  cleanup(m);
});

test('files left untracked during the review are not counted as changed at push time', () => {
  const dir = featureRepo({ review: { max_unreviewed_lines: 5 } });
  // agent-skills' planning files, never committed: they are not part of the push
  writeFiles(dir, { 'tasks/plan.md': Array.from({ length: 60 }, (_, i) => `line ${i}`).join('\n'), 'SPEC.md': 'x\n'.repeat(40) });
  assert.equal(personaReview(dir).code, 0);
  assert.equal(prePush(dir).status, 0, 'untracked files read by the review do not block the push');
  // a real change after the review still counts
  writeFiles(dir, { 'app.js': 'a\nb\nc\n' + Array.from({ length: 10 }, (_, i) => `n${i}`).join('\n') + '\n' });
  gitc(dir, ['commit', '-qam', 'feat: more']);
  assert.equal(prePush(dir).status, 2, 'committed lines beyond the ceiling still block');
  cleanup(dir);
});

// --- agent-skills' review records itself ----------------------------------------------------------------

import { verdictOf } from '../scripts/review-state.mjs';

const reviews = (dir) => JSON.parse(readFileSync(statePath(dir, 'reviews.json'), 'utf8'));
const transcript = (dir, text) => {
  const f = join(dir, '.transcript.jsonl');
  writeFiles(dir, { '.transcript.jsonl': [{ type: 'user', message: { role: 'user', content: '/kaizen:review' } }, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } }].map((e) => JSON.stringify(e)).join('\n') + '\n' });
  return f;
};

test('verdict: Critical findings block, REQUEST CHANGES asks for changes, an approval is ready, nothing is unread', () => {
  assert.equal(verdictOf('## Review Summary\n\n**Verdict:** APPROVE\n\n### Critical Issues\n- None\n\n### Nits\n- [a.js:1] name'), 'ready');
  assert.equal(verdictOf('**Verdict:** APPROVE\n\n### Critical Issues\n\n### Required Changes\n- x'), 'ready');
  assert.equal(verdictOf('### Critical Issues\n- [api.js:12] SQL injection on `name`'), 'blocked');
  assert.equal(verdictOf('- **Critical:** the token is logged in clear'), 'blocked');
  assert.equal(verdictOf('Critical: none\n\nVerdict: APPROVE'), 'ready');
  assert.equal(verdictOf('Critical: none'), 'unread', 'no finding is no approval (1.7.1)');
  assert.equal(verdictOf('**Verdict:** REQUEST CHANGES\n\n### Critical Issues\n- None found'), 'concerns');
  assert.equal(verdictOf('### Verdict\n- [x] **Request changes** — missing tests'), 'concerns');
  assert.equal(verdictOf(''), 'unread', 'fail closed (1.7.1)');
});

test('the code-reviewer persona (/kaizen:ship) records its review at once; other agents do not', () => {
  const dir = featureRepo();
  hook('evidence', dir, { tool_name: 'Agent', tool_input: { subagent_type: 'general-purpose' }, tool_response: 'looks good' });
  assert.equal(existsSync(statePath(dir, 'reviews.json')), false);
  personaReview(dir);
  const r = reviews(dir)['feat/x'];
  assert.deepEqual([r.verdict, r.depth, r.reviewers], ['ready', 'agent-skills', ['code-reviewer']]);
  assert.equal(prePush(dir).status, 0);
  hook('evidence', dir, { tool_name: 'Agent', tool_input: { subagent_type: 'code-reviewer' }, tool_response: { content: [{ type: 'text', text: '### Critical Issues\n- [app.js:2] data loss' }] } });
  assert.equal(reviews(dir)['feat/x'].verdict, 'blocked', 'the persona without the plugin prefix counts too');
  assert.match(prePush(dir).stderr, /⛔/);
  cleanup(dir);
});

test('the review skill (/kaizen:review) leaves a mark; the Stop hook reads the verdict from the turn', () => {
  const dir = featureRepo();
  hook('evidence', dir, { tool_name: 'Skill', tool_input: { skill: 'agent-skills:code-review-and-quality' } });
  assert.equal(existsSync(statePath(dir, 'reviews.json')), false, 'nothing recorded before the review is written');
  assert.equal(JSON.parse(readFileSync(statePath(dir, 'review-pending.json'), 'utf8')).source, 'code-review-and-quality');
  hook('stop', dir, { session_id: 'OTHER', transcript_path: transcript(dir, '**Verdict:** APPROVE') });
  assert.equal(existsSync(statePath(dir, 'reviews.json')), false, 'another session does not take the mark');
  hook('stop', dir, { transcript_path: transcript(dir, '## Review: feat/x\n\n**Verdict:** APPROVE\n\n### Critical Issues\n- None') });
  assert.equal(reviews(dir)['feat/x'].verdict, 'ready');
  assert.deepEqual(reviews(dir)['feat/x'].reviewers, ['code-review-and-quality']);
  assert.equal(prePush(dir).status, 0);
  hook('stop', dir, { transcript_path: transcript(dir, '### Critical Issues\n- x') });
  assert.equal(reviews(dir)['feat/x'].verdict, 'ready', 'the mark is used once');
  hook('evidence', dir, { tool_name: 'Skill', tool_input: { skill: 'agent-skills:spec-driven-development' } });
  assert.equal(JSON.parse(readFileSync(statePath(dir, 'review-pending.json'), 'utf8')), null, 'another skill leaves no mark');
  cleanup(dir);
});

test('the review records the model the hook saw run it, or null', () => {
  const dir = featureRepo();
  personaReview(dir);
  assert.equal(reviews(dir)['feat/x'].model, null, 'no model given: unknown, never guessed from the persona’s definition');
  hook('evidence', dir, { tool_name: 'Agent', tool_input: { subagent_type: 'kaizen:code-reviewer', model: 'opus' }, tool_response: '**Verdict:** APPROVE' });
  assert.equal(reviews(dir)['feat/x'].model, 'opus', 'the Agent tool’s model parameter');
  hook('evidence', dir, { tool_name: 'Skill', tool_input: { skill: 'kaizen:code-review-and-quality' } });
  const f = join(dir, '.transcript.jsonl');
  writeFiles(dir, { '.transcript.jsonl': `${JSON.stringify({ type: 'assistant', message: { role: 'assistant', model: 'claude-sonnet-5-5', content: [{ type: 'text', text: '**Verdict:** APPROVE' }] } })}\n` });
  hook('stop', dir, { transcript_path: f });
  assert.equal(reviews(dir)['feat/x'].model, 'claude-sonnet-5-5', 'the skill ran in the session: its last answer’s model');
  cleanup(dir);
});

test('review hooks inactive outside a Kaizen repo and for other tools', () => {
  const plain = tempRepo({ 'a.txt': '1' });
  personaReview(plain);
  assert.equal(existsSync(join(plain, '.kaizen')), false);
  cleanup(plain);
  const dir = featureRepo();
  hook('evidence', dir, { tool_name: 'Bash', tool_input: { subagent_type: 'agent-skills:code-reviewer' } });
  assert.equal(existsSync(statePath(dir, 'reviews.json')), false);
  cleanup(dir);
});
