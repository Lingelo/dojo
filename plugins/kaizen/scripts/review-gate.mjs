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
// 1.6.0: the criteria's recorded run (a forged `pass` would make a critical branch ready) and the practices.
// 1.7.0: the inbox, where a factory drops defect reports (`kaizen learn suggest`): the generator does not file
// its own (a list entry — shell.mjs stays frozen).
const TAMPER = /(reviews|review-pending|hooks-seen|push-offers|phase|gate-offers|session-edits|quality|ledger-cursor|criteria|practices)\.json|(friction|ledger)\.jsonl|review-hooks\.mjs|(^|[\\/])inbox([\\/]|$)/;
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
//   item) is put into the command's text, read again as if written out (see `readings` below);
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
const CD_TOWARD_GIT = /kaizen[\\/]+state|\.git\b|--(git-dir|git-common-dir|absolute-git-dir|git-path)\b/i;
async function writesState(root) {
  const { isAbsolute, join, relative, resolve, sep } = await import('node:path');
  const { execFileSync } = await import('node:child_process');
  const { realPath, stateDirs } = await import('./lib.mjs');
  const d = stateDirs(root);
  const cwd = resolve(input.cwd || root);
  // Both sides compared as real paths: the state folders come from git (macOS /private/var, Windows long
  // names), the paths the reader resolves from the session's cwd, which may be a symbolic link (/var) or an
  // 8.3 short name (RUNNER~1) — compared as written, nothing would ever match and every write went through.
  const norm = (p) => {
    const x = realPath(resolve(p));
    return process.platform === 'win32' ? x.toLowerCase() : x;
  };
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

  const { bashWritesIn, shellCommands, withoutHeredocs, READ_BUDGET_MS, UnreadableCommand } = await import('./shell.mjs');
  // The work below that is not the reader's keeps to the reader's budget: past it, the command is blocked.
  const until = Date.now() + READ_BUDGET_MS;
  const inTime = () => {
    if (Date.now() > until) throw new UnreadableCommand(READ_BUDGET_MS);
  };
  // The text tests skip the bodies of here-documents (a commit message quoting these patterns) unless the
  // command line has a shell run one (`bash <<'EOF'`, `cat <<EOF | sh`); a redirection target sits on the line.
  const commandLine = withoutHeredocs(command);
  const feedsShell = /(^|[\s;&|(])(ba|z|da|k)?sh(\s+-[\w-]+)*\s*<<|\|\s*(ba|z|da|k)?sh(\s|$)/.test(commandLine);
  const line = feedsShell ? flat : flatCommand(commandLine);
  if (SUBST_THEN_KAIZEN.test(line.replace(/[\\/]+/g, '/')) || GIT_PATH_KAIZEN.test(line)) return true;

  // Variables this command sets (each alternative bounded: linear), by assignment, `export` or as a `for`
  // loop's variable, in the order written: a value naming an earlier one is expanded first (`B=$A/state`).
  // A value made of path characters only is put into the command's text, and the command read again per
  // value: the reader then follows `cd "$S"`, an absolute `$S`, `"${S%/}/…"` as if written out (bash does not
  // parse an expanded value again, so a value with `#`, `;`, `>`, a quote or a glob is never put in). At most
  // 16 readings and 64 variables; past that (capped), a literal value with a `.git`, `kaizen` or `state`
  // segment marks its variable, dropped values included. A value that is not put in marks it when it goes
  // toward git's or Kaizen's folder (`kaizen/state`, `.git`, `git rev-parse`, KAIZEN_STATE_DIR; not a bare
  // `$(git ls-files plugins/kaizen)`), so a reading left out fails closed.
  const VAR = /\$\{([A-Za-z_]\w*)[^}]*\}|\$([A-Za-z_]\w*)/;
  const varName = (t) => VAR.exec(t)?.slice(1).find(Boolean);
  const values = new Map();
  const assigned = new Set();
  const toward = new Set();
  const towardGit = new Set();
  const towardKaizen = new Set();
  const expandValue = (v) => {
    let out = [v];
    for (let i = 0; i < 4; i++) {
      const next = [];
      for (const w of out) {
        const m = VAR.exec(w);
        const vs = m && values.get(m[1] || m[2]);
        if (!vs) next.push(w);
        else for (const x of vs) next.push(w.slice(0, m.index) + x + w.slice(m.index + m[0].length));
      }
      out = next.slice(-16);
    }
    return out;
  };
  const nonLiteral = new Set();
  const literalToward = [];
  let capped = false;
  const PATH_ONLY = /^[\w./:@%+,=-]+$/;
  const SEGMENT_TOWARD = /(^|[\\/])(\.git|kaizen|state)([\\/]|$)/i;
  const SUBST_TOWARD = /kaizen[\\/]+state|KAIZEN_STATE_DIR|\.git\b|git\s+rev-parse/i;
  const setValue = (name, raw) => {
    assigned.add(name);
    for (const v of expandValue(raw.replace(/["']/g, ''))) {
      if (PATH_ONLY.test(v)) {
        // Read exactly in the readings below; marked only if a reading is left out (capped).
        const list = values.get(name) || [];
        list.push(v);
        if (list.length > 16) capped = true;
        values.set(name, list.slice(-16));
        if (SEGMENT_TOWARD.test(v)) literalToward.push(name);
      } else {
        nonLiteral.add(name);
        // Built on a variable already marked (`G=$(git rev-parse --git-dir); K="$G/kaizen"`): marked too.
        const via = varName(v);
        const onToward = via !== undefined && (toward.has(via) || towardGit.has(via));
        if (SUBST_TOWARD.test(v) || onToward) toward.add(name);
        if (CD_TOWARD_GIT.test(v) || (via !== undefined && towardGit.has(via))) towardGit.add(name);
        if (KAIZEN_FOLDER.test(v) || (onToward && /(^|[\\/])kaizen([\\/]|$)/i.test(v))) towardKaizen.add(name);
      }
    }
  };
  const markCapped = () => {
    for (const name of literalToward) for (const set of [toward, towardGit, towardKaizen]) set.add(name);
  };
  // A value runs to the end of its word: quoted parts, substitutions and plain characters (`S="$A"/state`).
  const ASSIGN = /(^|[\s;&|(])([A-Za-z_]\w*)=((?:"[^"]*"|'[^']*'|\$\([^()]*\)|`[^`]*`|\$(?!\()|[^\s;&|"'`$])*)/g;
  const FOR = /(^|[\s;&|(])for\s+([A-Za-z_]\w*)\s+in\s+([^;&|\n]*)/g;
  const sets = [...[...command.matchAll(ASSIGN)].map((m) => ({ m, loop: false })), ...[...command.matchAll(FOR)].map((m) => ({ m, loop: true }))];
  for (const { m, loop } of sets.sort((a, b) => a.m.index - b.m.index)) {
    inTime();
    if (loop) for (const item of m[3].match(/"[^"]*"|'[^']*'|\$\([^()]*\)|`[^`]*`|[^\s"'`]+/g) || []) setValue(m[2], item);
    else setValue(m[2], m[3]);
  }
  if (capped) markCapped();

  const prs = norm(join(d.shared, 'pr'));
  const writesIn = (text) => {
    // `cd`/`pushd` targets the reader cannot follow, toward git's: the first word that is no option
    // (`cd -P …`), and the raw text after `cd` (the reader splits an unquoted `cd $(git rev-parse
    // --git-dir)`), or a variable set toward it (`G=$(git rev-parse --git-dir); cd "$G"`).
    const cds = [
      ...shellCommands(text).filter((c) => /^(cd|pushd)$/.test(c.words[0])).map((c) => c.words.slice(1).find((w) => !w.startsWith('-')) || ''),
      ...[...text.matchAll(/(^|[\s;&|(])(cd|pushd)\s+((-\S+\s+)*)("[^"]*"|'[^']*'|\$\([^()]*\)\S*|`[^`]*`\S*|[^\s;&|]+)/g)].map((m) => m[5].replace(/["']/g, '')),
    ].filter((t) => UNEXPANDED.test(t) && (CD_TOWARD_GIT.test(t) || towardGit.has(varName(t))));
    const cdIntoKaizen = cds.some((t) => KAIZEN_FOLDER.test(t) || towardKaizen.has(varName(t)));
    const isProtected = (p) => {
      const at = p.search(UNEXPANDED);
      if (at >= 0) {
        // The literal folder before the unexpanded part: `.git/kaizen/state/branches/$K/…` is in a state
        // folder (but `pr/$N.json`, the cache `watch` keeps, is not, unless N climbs out or is set here to
        // what no reading puts in: a substitution, or values past the cap).
        const head = p.slice(0, at).replace(/[\\/]+[^\\/]*$/, '');
        const word = p.slice(at);
        const name = varName(word);
        const readExactly = !assigned.has(name) || (!nonLiteral.has(name) && !capped);
        const prCache = (norm(head) === prs || norm(head).startsWith(prs + sep)) && !folderOrState(word) && !word.includes('..') && readExactly;
        if (head && resolvedFolder(head) && !prCache) return true;
        const variable = /^\$\{?([A-Za-z_]\w*)/.exec(word)?.[1];
        return folderOrState(word) && (KAIZEN_FOLDER.test(word) || /KAIZEN_STATE_DIR/.test(word) || (variable !== undefined && toward.has(variable)));
      }
      if (resolved(p)) return true;
      if (!cds.length) return false;
      const rel = relative(cwd, p);
      const inside = !rel.startsWith('..') && !isAbsolute(rel);
      return /^kaizen([\\/]|$)/i.test(rel) || /kaizen[\\/]+state/i.test(rel) || (cdIntoKaizen && inside && folderOrState(rel));
    };
    return bashWritesIn(text, cwd, isProtected).length > 0;
  };
  // The command as written first: a path written out is refused whatever else the command holds.
  if (writesIn(command)) return true;
  // Then with each combination of literal values put in (the variables the command uses, at most 64).
  const used = new Set([...command.matchAll(/\$\{?([A-Za-z_]\w*)/g)].map((m) => m[1]));
  const names = [...values.keys()].filter((n) => used.has(n));
  if (names.length > 64) capped = true;
  let readings = [];
  for (const name of names.slice(0, 64)) {
    const re = new RegExp(`\\$\\{${name}([^}\\w][^}]*)?\\}|\\$${name}(?!\\w)`, 'g');
    const next = [];
    for (const r of readings.length ? readings : [command]) {
      inTime();
      for (const v of values.get(name)) next.push(r.replace(re, () => v));
    }
    if (next.length > 16) capped = true;
    readings = next.slice(-16);
  }
  if (capped) {
    markCapped();
    if (writesIn(command)) return true;
  }
  return readings.some(writesIn);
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
        'gate-offers.json, session-edits.json, quality.json, criteria.json, practices.json, the friction and cost logs) is only written by the hooks and the CLI, the inbox (inbox/) only by the factory, and the frozen contract is only opened by the user. ' +
        'To read the state: `review status`, `contract status`, `criteria`, `evidence`, `metrics`, `cost`, `learn suggest`; to record the criteria: `criteria --run`; to decide on a learning candidate: `learn decide`. To push without a review: push, and the user confirms it in Claude Code\'s prompt. ' +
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

  // A persona launched in the background may have delivered its review in this very turn (1.7.1).
  try {
    (await import('./review-turns.mjs')).settleReview(root, { session: input.session_id || null, transcript: input.transcript_path || null });
  } catch {} // not recorded: the push is decided on what is
  const { checkPush } = await import('./review-state.mjs');
  const res = checkPush(root);
  // Risk critical (1.6.0): reviewed and covering HEAD, the push still goes to the person — every time, no
  // first stop (the review is done; what is left is theirs to read).
  if (res.allowed && res.confirm) {
    // Bypass mode has nobody to ask: askUser refuses, and the event says so rather than "confirm".
    const kind = input.permission_mode === 'bypassPermissions' ? 'critical_refused' : 'critical_confirm';
    logFriction(root, { gate: 'push', kind, branch: res.branch, source: 'claude' });
    askUser(
      `[kaizen] ${res.branch}: ${res.reason}. Push it?`,
      'The person pushes the reviewed branch themselves (risk critical)',
      '[kaizen] Risk critical: if the person declined, leave the branch as it is and tell them it is reviewed and ready for them to push.',
    );
  }
  if (res.allowed) {
    if (res.exploration) logFriction(root, { gate: 'push', kind: 'exploration_unreviewed', branch: res.branch, lines: res.branch_lines, source: 'claude' });
    process.exit(0);
  }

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
