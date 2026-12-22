#!/usr/bin/env node
// Kaizen — PreToolUse hook (Bash): no `git push` of a branch without a recorded review.
//
// Stops the push until agent-skills' review (`/kaizen:review` or `/kaizen:ship`) has recorded the pushed
// state: the first push makes Claude ask the user, the review first; a second push of the same commit
// reaches Claude Code's own permission prompt, where only the user can let it go out unreviewed.
// It also refuses direct writes to Kaizen's gate state files (review, frozen-contract phase, gate offers,
// the session's edited files), manual calls to the evidence and gate hooks, and `contract open` run by
// Claude: these states are only written by the CLI the user runs and by the hooks.
// Only active in a repo initialized by Kaizen (.kaizen/config.json). Exit 2 = block.
// Any internal error lets the command through: a broken gate must never block the work — but a command
// that cannot be read within the budget (shell.mjs armReadBudget) is blocked: a hook killed by its
// timeout would let it through unseen.

import { readFileSync } from 'node:fs';

let input = {};
try {
  input = JSON.parse(readFileSync(0, 'utf8') || '{}');
} catch {}

const command = String(input.tool_input?.command || '');
const filePath = String(input.tool_input?.file_path || input.tool_input?.notebook_path || '');
// Cheap filters before any import: this hook sees every Bash command and every write.
// A push only says "maybe" here: shell.mjs gitPushes reads the command as commands (a commit message or an
// echo naming `git push` is not a push; `bash -c "git push"`, `eval`, `(git push)`, `env X=1 git push` are).
// The filters read the command flattened as the reader reads it (shell.mjs flatCommand: quotes, `$`,
// backslashes, line continuations dropped — linear): `git pu''sh`, `g\it push`, `git \⏎ push` are pushes too.
const { armReadBudget, flatCommand } = await import('./shell.mjs');
const flat = flatCommand(command);
const PUSH = /\bpush\b/;
const maybePush = (f) => PUSH.test(f) && /git/i.test(f);
// The files only the hooks write: what the gates decide on, and since 1.5.0 what `kaizen evidence` reports
// to a factory (the quality result, the friction and cost logs and the ledger's cursor).
const TAMPER = /(reviews|review-pending|hooks-seen|push-offers|phase|gate-offers|session-edits|quality|ledger-cursor)\.json|(friction|ledger)\.jsonl|review-hooks\.mjs/;
// The frozen contract is opened by the user only (a typed /kaizen:spec, or `contract open` in a terminal);
// the gates' private modes and offers are the hooks' own: Claude running them is refused.
// A script calling the state writers (setPhase, writeState, gateOffer) directly is refused too. The cheap
// tests (independent, linear: this runs on every Bash command) only say "maybe"; shell.mjs
// callsGateState reads the command one simple command at a time (quotes, ${K}, here-documents,
// bash -c), so a commit message or a grep naming them is not a call.
const isBash = !input.tool_name || input.tool_name === 'Bash';
// Where the state lives (lib.mjs stateDirs, 1.5.0): `.git/kaizen/state/` and its `branches/` (the common
// directory's, even from a linked worktree), Kaizen ≤ 1.4's `.kaizen/state/` (a file forged there would be
// migrated in), and a `state.dir` / KAIZEN_STATE_DIR of the user's.
// On the text, only what 1.4 refused and nothing that a commit message says in passing: a state file named
// with the old `.kaizen/state` path (read or write), or the hooks' script. The folders themselves are
// protected by what the command writes: the shell reader's paths (cd, pushd, subshells, git -C, `rm`, `cp`,
// `mv`, redirections, interpreters' writes), resolved and compared with them (writesState below). The text
// only says "maybe": a state file's name, or `kaizen` anywhere (`rm -rf .git/kaizen` names no file).
const stateWrite = input.tool_name === 'Bash'
  ? TAMPER.test(flat) && /\.kaizen[\\/]?state|review-hooks\.mjs/.test(flat)
  : /(^|[\\/])\.?kaizen[\\/]state[\\/]/i.test(filePath) && TAMPER.test(filePath);
// `git rev-parse --git-path kaizen…` prints Kaizen's folder in git's: refused on the text, read or write.
const GIT_PATH_KAIZEN = /--git-path[\s=]+['"]?kaizen([\\/)'"`;&|]|\s|$)/i;
const maybeCustomState = !stateWrite && (input.tool_name === 'Bash' ? TAMPER.test(flat) || /kaizen/i.test(flat) : TAMPER.test(filePath));
const maybeCall = input.tool_name === 'Bash' && /\b(node|deno|bun)\b/.test(flat)
  && (/-gate\.mjs/.test(flat) || /\b(setPhase|writeState|gateOffer|freezeOnCodeEdit)\b/.test(flat) || (/\bcontract\b/.test(flat) && /\bopen\b/.test(flat)));

// The user's approval goes through Claude Code's own permission prompt ("ask"). In bypass-permissions
// mode nothing guarantees that prompt is shown: refuse instead, the safe option stays open.
function askUser(reason, safe, context = null) {
  if (input.permission_mode === 'bypassPermissions') {
    process.stderr.write(`${reason}\n[kaizen] Claude Code is in bypass-permissions mode: the user cannot be asked. ${safe}, or the user leaves that mode and you retry.\n`);
    process.exit(2);
  }
  const out = { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: reason };
  if (context) out.additionalContext = context;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: out }));
  process.exit(0);
}
if (!stateWrite && !maybeCall && !maybeCustomState && (!isBash || !maybePush(flat))) process.exit(0);

// Does this tool call write in the folders this checkout's state really uses (a custom state.dir included)?
// Write/Edit: the file's path. Bash: each path the shell reader says the command writes or removes, tested
// on its own — never on the whole command, where a commit scope `(kaizen)` or `plugins/kaizen/` would count:
// - resolved: in a state folder, the hooks' files (TAMPER) or anything without an extension, a folder,
//   existing or not (`mkdir -p …/branches/<key> && cp …`) — not `pr/<n>.json`, deleted to start a follow-up
//   over, nor `gate.json` (`kaizen gate off` exists); a state folder itself; a folder above one inside git's
//   own (`rm -rf .git/kaizen`), never the working tree (`cp -r t/. .`);
// - not expandable by the reader (`$…`, backticks, `~`) — the reader resolves the path against the cwd
//   first, so `<cwd>/.git/kaizen/state/branches/$K/reviews.json` arrives as one string: its literal folder
//   before the first `$` is tested as a resolved path (inside a state folder: refused, whatever follows);
//   then the unexpanded word, the hooks' files or a folder, when it goes through Kaizen's folder
//   (`` `git rev-parse --git-dir`/kaizen/state/… ``, `…/.git/kaizen`) or KAIZEN_STATE_DIR, or starts with a
//   variable this command sets from a substitution toward it (`G=$(git rev-parse --git-common-dir); rm -rf
//   "$G/kaizen"`; the Bash tool keeps no shell state between calls) — a copy to `"$TMPDIR/kaizen"` or
//   `~/.claude/plugins/cache/dojo/kaizen` is no state. A variable set to a literal value (assignment, `for`
//   item) is expanded first, in paths and cd targets alike, and the result tested as written out;
// - after a `cd`/`pushd` the reader cannot follow, into git's folder (`cd "$(git rev-parse --git-dir)"`,
//   `cd ~/…/.git/kaizen/state`; not `cd "$(git rev-parse --show-toplevel)/plugins/kaizen"`): the paths it
//   resolved against the wrong folder, when they go through `kaizen` (or, the cd target being Kaizen's
//   state folder, any of the hooks' files or folder).
// A redirection into `"$(…)/kaizen/state/…"` is dropped by the reader: a substitution followed by Kaizen's
// folder, `.git/` before it or not (`)/kaizen`, `)/.git/kaizen/state` as a whole word, or `)/kaizen/state/…`),
// and `--git-path kaizen…` are refused on the text — which no commit scope `(kaizen)` and no
// `"$(pwd)/kaizen/README"` matches. A read such as
// `ls "$(git rev-parse --git-dir)/kaizen"` is refused with it: `kaizen status --json` names the folders.
const KAIZEN_FOLDER = /(^|[\\/])kaizen[\\/]+state([\\/]|$)|\.git[\\/]+kaizen([\\/]|$)/i;
// Tested on the line with every run of separators made one `/` (each step below then has one way to match:
// linear): `/./` and `/../` after the substitution included.
const SUBST_THEN_KAIZEN = /[)`](\/\.{1,2})*\/(\.git\/)?kaizen(\/state)?\/?(['"\s;&|<>]|$)|[)`](\/\.{1,2})*\/(\.git\/)?kaizen\/state\//i;
const UNEXPANDED = /[$`]|(^|[\\/])~([\\/]|$)/;
const TOWARD_STATE = /kaizen|\.git\b|git\s+rev-parse/i;
const CD_TOWARD_GIT = /kaizen[\\/]+state|\.git\b|--(git-dir|git-common-dir|absolute-git-dir|git-path)\b/i;
async function writesState(root) {
  const { isAbsolute, join, relative, resolve, sep } = await import('node:path');
  const { execFileSync } = await import('node:child_process');
  const { stateDirs } = await import('./lib.mjs');
  const d = stateDirs(root);
  const cwd = resolve(input.cwd || root);
  const norm = (p) => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p));
  const dirs = [...new Set([d.shared, d.branch, d.worktree, d.legacy].map(norm))];
  let gits = [];
  try {
    gits = execFileSync('git', ['rev-parse', '--git-dir', '--git-common-dir'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split(/\r?\n/).map((g) => norm(resolve(root, g)));
  } catch {}
  const inGit = (x) => gits.some((g) => x === g || x.startsWith(g + sep));
  const folderOrState = (p) => TAMPER.test(p) || !/\.[a-z0-9]+$/i.test(p);
  const resolved = (p) => {
    const x = norm(p);
    return dirs.some((dir) => x === dir || (x.startsWith(dir + sep) && folderOrState(x.slice(dir.length))) || (dir.startsWith(x + sep) && inGit(x)));
  };
  // A folder in (or above, inside git's) a state folder: whatever is written under it is.
  const resolvedFolder = (p) => {
    const x = norm(p);
    return dirs.some((dir) => x === dir || x.startsWith(dir + sep) || (dir.startsWith(x + sep) && inGit(x)));
  };
  if (input.tool_name !== 'Bash') return resolved(resolve(cwd, filePath));

  const { bashWritesIn, shellCommands, withoutHeredocs } = await import('./shell.mjs');
  // The text tests skip here-document bodies (a commit message quoting these patterns); a redirection target
  // sits on the command line.
  const line = flatCommand(withoutHeredocs(command));
  if (SUBST_THEN_KAIZEN.test(line.replace(/[\\/]+/g, '/')) || GIT_PATH_KAIZEN.test(line)) return true;
  // Variables this command sets (each alternative bounded: linear), by assignment or as a `for` loop's
  // variable. A literal value is expanded into the paths and cd targets below, which then go through the
  // same tests as a path written out (`S=.git/kaizen/state; cd "$S"`, `for f in plugins/kaizen/docs/*.md`).
  // A value the reader cannot expand either (`$(…)`, backticks) counts when it goes toward git's or
  // Kaizen's folder.
  const values = new Map();
  const assigned = new Set();
  const toward = new Set();
  const towardGit = new Set();
  const towardKaizen = new Set();
  const unquote = (v) => v.replace(/^"(.*)"$|^'(.*)'$/s, '$1$2');
  const setValue = (name, raw) => {
    assigned.add(name);
    const v = unquote(raw);
    if (!UNEXPANDED.test(v) && !/[\s;&|<>()]/.test(v)) {
      if (!values.has(name)) values.set(name, []);
      if (values.get(name).length < 16) values.get(name).push(v);
      return;
    }
    if (TOWARD_STATE.test(v)) toward.add(name);
    if (CD_TOWARD_GIT.test(v)) towardGit.add(name);
    if (KAIZEN_FOLDER.test(v)) towardKaizen.add(name);
  };
  for (const m of command.matchAll(/(^|[\s;&|(])([A-Za-z_]\w*)=("[^"]*"|'[^']*'|\$\([^()]*\)|`[^`]*`|[^\s;&|]*)/g)) setValue(m[2], m[3]);
  for (const m of command.matchAll(/(^|[\s;&|(])for\s+([A-Za-z_]\w*)\s+in\s+([^;&|\n]*)/g)) {
    for (const item of m[3].match(/"[^"]*"|'[^']*'|\$\([^()]*\)|`[^`]*`|[^\s"'`]+/g) || []) setValue(m[2], item);
  }
  // A word with the literal values of the variables it starts with or contains: each expansion (at most 16).
  const VAR = /\$\{([A-Za-z_]\w*)\}|\$([A-Za-z_]\w*)/;
  const expand = (word) => {
    let out = [word];
    for (let i = 0; i < 4; i++) {
      const next = [];
      for (const w of out) {
        const m = VAR.exec(w);
        const vs = m && values.get(m[1] || m[2]);
        if (!vs) next.push(w);
        else for (const v of vs) next.push(w.slice(0, m.index) + v + w.slice(m.index + m[0].length));
      }
      out = next.slice(0, 16);
    }
    return out;
  };
  // `cd`/`pushd` targets the reader cannot follow: the first word that is no option (`cd -P …`), and the raw
  // text after `cd` (the reader splits an unquoted `cd $(git rev-parse --git-dir)`). Expanded to a literal
  // path, a target is a base the written paths are resolved from again; otherwise it counts when it goes
  // toward git's folder (`cd "$(git rev-parse --git-dir)"`, `G=$(git rev-parse --git-dir); cd "$G"`).
  const varName = (t) => VAR.exec(t)?.slice(1).find(Boolean);
  const variableToward = (t) => towardGit.has(varName(t));
  const cdBases = [];
  const cds = [];
  for (const t of [
    ...shellCommands(command).filter((c) => /^(cd|pushd)$/.test(c.words[0])).map((c) => c.words.slice(1).find((w) => !w.startsWith('-')) || ''),
    ...[...command.matchAll(/(^|[\s;&|(])(cd|pushd)\s+((-\S+\s+)*)("[^"]*"|'[^']*'|\$\([^()]*\)\S*|`[^`]*`\S*|[^\s;&|]+)/g)].map((m) => unquote(m[5])),
  ]) {
    if (!UNEXPANDED.test(t)) continue;
    for (const e of expand(t)) {
      if (!UNEXPANDED.test(e)) cdBases.push(resolve(cwd, e));
      else if (CD_TOWARD_GIT.test(e) || variableToward(e)) cds.push(e);
    }
  }
  const cdIntoKaizen = cds.some((t) => KAIZEN_FOLDER.test(t) || towardKaizen.has(varName(t)));
  const prs = norm(join(d.shared, 'pr'));
  const literal = (p) => {
    if (resolved(p)) return true;
    const rel = relative(cwd, p);
    const inside = !rel.startsWith('..') && !isAbsolute(rel);
    if (inside && cdBases.some((base) => resolved(resolve(base, rel)))) return true;
    if (!cds.length) return false;
    return /^kaizen([\\/]|$)/i.test(rel) || /kaizen[\\/]+state/i.test(rel) || (cdIntoKaizen && inside && folderOrState(rel));
  };
  const unexpanded = (p, at) => {
    // The literal folder before the unexpanded part: `.git/kaizen/state/branches/$K/…` is in a state folder
    // (but `pr/$N.json`, the cache `watch` keeps, is not, unless N is set in the command or climbs out).
    const head = p.slice(0, at).replace(/[\\/]+[^\\/]*$/, '');
    const word = p.slice(at);
    const name = varName(word);
    const prCache = (norm(head) === prs || norm(head).startsWith(prs + sep)) && !folderOrState(word) && !word.includes('..') && !assigned.has(name);
    if (head && resolvedFolder(head) && !prCache) return true;
    const variable = /^\$\{?([A-Za-z_]\w*)/.exec(word)?.[1];
    return folderOrState(word) && (KAIZEN_FOLDER.test(word) || /KAIZEN_STATE_DIR/.test(word) || (variable !== undefined && toward.has(variable)));
  };
  const isProtected = (p) => {
    // The reader resolved the path against the cwd: a value that is absolute replaces it.
    const rel = p.startsWith(cwd + sep) ? p.slice(cwd.length + 1) : null;
    const forms = rel !== null && VAR.test(rel) ? expand(rel).map((e) => (UNEXPANDED.test(e) ? join(cwd, e) : resolve(cwd, e))) : expand(p);
    return forms.some((f) => {
      const at = f.search(UNEXPANDED);
      return at >= 0 ? unexpanded(f, at) : literal(f);
    });
  };
  return bashWritesIn(command, cwd, isProtected).length > 0;
}
// Which reading of the command was running if it ran out of budget: the gate the stop is logged under.
let reading = 'push';

try {
  const { existsSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { repoRoot } = await import('./lib.mjs');
  const root = repoRoot(input.cwd || process.cwd());
  if (!root || !existsSync(join(root, '.kaizen', 'config.json'))) process.exit(0);
  const { logFriction } = await import('./lib.mjs');
  armReadBudget();
  reading = 'state';
  const tamper = stateWrite || (maybeCustomState && (await writesState(root))) || (maybeCall && (await import('./shell.mjs')).callsGateState(command));
  if (tamper) {
    logFriction(root, { gate: 'state', kind: 'refused', source: 'claude' });
    process.stderr.write(
      '[kaizen] Kaizen\'s gate state (reviews.json, review-pending.json, hooks-seen.json, push-offers.json, phase.json, ' +
        'gate-offers.json, session-edits.json, quality.json, the friction and cost logs) is only written by the hooks, and the frozen contract is only opened by the user. ' +
        'To read the state: `review status`, `contract status`, `evidence`, `metrics`, `cost`. To push without a review: push, and the user confirms it in Claude Code\'s prompt. ' +
        'To change the contract: the user types /kaizen:spec (or confirms your change in Claude Code\'s prompt).\n',
    );
    process.exit(2);
  }
  if (!isBash || !maybePush(flat)) process.exit(0);
  // Turned off: the push is not read at all (a command too long to read is not this gate's to block).
  const { loadConfig } = await import('./lib.mjs');
  if (loadConfig(root).review.require_before_push === false) process.exit(0);
  // Deleting a remote branch or pushing only tags publishes no new code: every push of the command must be one.
  const { gitPushes, publishesNoCode } = await import('./shell.mjs');
  armReadBudget();
  reading = 'push';
  const pushes = gitPushes(command);
  if (!pushes.length || pushes.every(publishesNoCode)) process.exit(0);

  const { checkPush } = await import('./review-state.mjs');
  const res = checkPush(root);
  if (res.allowed) process.exit(0);

  const { pushReasonKey } = await import('./lib.mjs');
  const { pushOffer, askQuestion } = await import('./review-state.mjs');
  // First push of this commit: Claude asks the user, review first. Second one: they chose to skip it —
  // Claude Code's own permission prompt, which Claude cannot answer for them. Approving it is logged,
  // never recorded as a review.
  if (!pushOffer(root, res.branch, { take: true })) {
    logFriction(root, { gate: 'push', kind: 'asked', reason: pushReasonKey(res), branch: res.branch, source: 'claude' });
    process.stderr.write(askQuestion(res));
    process.exit(2);
  }
  logFriction(root, { gate: 'push', kind: 'skip_confirm', reason: pushReasonKey(res), branch: res.branch, source: 'claude' });
  askUser(
    `[kaizen] ${res.branch}: ${res.reason}. You chose to push without a review — confirm? (No: Claude runs /kaizen:review.)`,
    'Run /kaizen:review, then push',
    '[kaizen] If the user declined this push, they want the review after all — run /kaizen:review on the ' +
      'branch now (Critical fixes), then push again. If they approved, the push went out unreviewed.',
  );
} catch (err) {
  const { isUnreadable, refuseUnreadable, repoRoot } = await import('./lib.mjs');
  if (isUnreadable(err)) refuseUnreadable(repoRoot(input.cwd || process.cwd()), reading, err);
  process.stderr.write(`[kaizen] review-gate: ${err.message} — push let through.\n`);
  process.exit(0);
}
