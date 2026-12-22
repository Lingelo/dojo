#!/usr/bin/env node
// Kaizen — no weakening. Two modes:
//
//   (default)  PreToolUse on Bash: before a `git commit` runs, reads what it is about to record (the index,
//              plus what a `git add` in the same command, `commit -a` or commit paths bring in — the secret
//              gate's commitPlan) and looks for the moves that make a check pass by lowering it
//              (scripts/weakening.mjs: tests deleted or disabled, assertions removed, thresholds lowered,
//              CI made non-blocking). The commit is simulated in a copy of the index (weakening.mjs
//              commitChanges): deletions staged earlier count, a `git rm` in the same command too; any
//              other write to an analysed file in the same command is stopped — commit it apart.
//              Found: stopped once so Claude asks the user; the same commit retried reaches Claude Code's
//              permission prompt, which only the user answers (refused in bypass mode).
//   --stop     Stop: the same analysis on the uncommitted changes of the files this session edited
//              (post-edit.mjs keeps them). A Stop hook cannot ask the user: it blocks once per distinct set
//              of findings, then lets the turn end — Claude must report it.
//
// Only active in a Kaizen repository with `weakening.enabled` (default). Any internal error lets the
// command through: a broken gate never blocks work — but a command that cannot be read within the budget
// (shell.mjs armReadBudget) is blocked: a hook killed by its timeout would let it through unseen.

import { readFileSync } from 'node:fs';

let input = {};
try {
  input = JSON.parse(readFileSync(0, 'utf8') || '{}');
} catch {}

const mode = process.argv.includes('--stop') ? 'stop' : 'pre';
const command = String(input.tool_input?.command || '');
if (mode === 'pre' && input.tool_name && input.tool_name !== 'Bash') process.exit(0);
// Cheap filter before the analysis (this hook sees every Bash command; it saves ~25 ms of imports and
// reading): the command flattened as the reader reads it — `Git commit`, `git com''mit` pass.
const { armReadBudget, mayCommit } = await import('./shell.mjs');
if (mode === 'pre' && !mayCommit(command)) process.exit(0);

try {
  const { existsSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { askUser, gateOffer, loadConfig, logFriction, readState, repoRoot, writeState } = await import('./lib.mjs');
  const { collectChanges, commitChanges, findWeakening, fingerprint, formatWeakening, isAnalysed } = await import('./weakening.mjs');
  const cwd = input.cwd || process.cwd();
  // The commit: its paths made absolute from the folder each command runs in (cd, pushd, subshells,
  // git -C), and the repository it runs in — not necessarily the one Claude's folder is in.
  let plan = null;
  if (mode === 'pre') {
    const { commitPlan } = await import('./secrets.mjs');
    armReadBudget(); // each reading of the command has its own budget (the git calls between are not counted)
    plan = commitPlan(command, cwd);
    if (!plan.commit) process.exit(0);
  }
  const root = repoRoot(plan?.dir || cwd);
  if (!root || !existsSync(join(root, '.kaizen', 'config.json'))) process.exit(0);
  const config = loadConfig(root);
  if (config.weakening.enabled === false) process.exit(0);
  const session = input.session_id || null;
  const list = (findings) => `${formatWeakening(findings.slice(0, 20))}${findings.length > 20 ? `\n  … and ${findings.length - 20} more` : ''}`;
  const kinds = (findings) => [...new Set(findings.map((f) => f.kind))];
  // The files of the findings (1.7.0): what `kaizen learn suggest` names as the candidate's files.
  const filesOf = (findings) => [...new Set(findings.map((f) => f.file).filter(Boolean))].slice(0, 20);
  const INSTEAD =
    'What to do instead:\n' +
    '  - A failing test is information: fix the code (or the test, if it asserts something wrong — and keep it as strict).\n' +
    '  - Moving or renaming tests is fine: keep the same tests and assertions, and the gate stays quiet.\n' +
    '  - A flaky or out-of-scope failure: leave the test as it is and tell the user; do not silence it.\n';

  if (mode === 'stop') {
    const edits = readState(root, 'session-edits.json', {});
    const mine = session ? edits[session] : null;
    if (!mine?.files?.length) process.exit(0);
    const findings = findWeakening(collectChanges(root, { worktree: true, untrackedFiles: true, paths: mine.files }), config);
    if (!findings.length) process.exit(0);
    const fp = fingerprint(findings);
    if ((mine.reported || []).includes(fp)) process.exit(0);
    edits[session] = { ...mine, reported: [...(mine.reported || []), fp].slice(-50) };
    writeState(root, 'session-edits.json', edits);
    logFriction(root, { gate: 'weakening', kind: 'stop_blocked', kinds: kinds(findings), files: filesOf(findings), findings: findings.length, source: 'claude' });
    process.stderr.write(
      `[kaizen] No weakening: this turn's uncommitted changes weaken verification (${findings.length} finding(s)).\n${list(findings)}\n` +
        INSTEAD +
        '  - Restore what was weakened, or, if it was intended, ask the user before committing it and say so in your answer.\n' +
        'This stop happens once for these findings; the commit will be checked again.\n',
    );
    process.exit(2);
  }

  const { commandFolder, commandWrites, folders, gitCall, shellCommands } = await import('./shell.mjs');
  const { basename, resolve } = await import('node:path');
  const { pathInRepo, planInRepo } = await import('./lib.mjs');
  const { statSync } = await import('node:fs');
  // What the same command does to the repository before the commit: `git rm` and `git mv` are simulated;
  // any other write to a file the analysis reads cannot be seen before it runs — committed apart, it can.
  armReadBudget();
  const cmds = shellCommands(command);
  const dirs = folders(cmds, cwd);
  const found = cmds.findIndex((c) => gitCall(c.words)?.sub === 'commit');
  const at = found < 0 ? cmds.length : found; // the commit not located: every command may come first
  // Compared through real paths: git's root is real, Claude's folder may be a symlink or a short name.
  const relOf = (abs) => pathInRepo(root, abs);
  const isDir = (abs) => {
    try {
      return statSync(abs).isDirectory();
    } catch {
      return false;
    }
  };
  const removed = [];
  const moved = [];
  const unread = [];
  for (const [i, c] of cmds.slice(0, at).entries()) {
    const folder = commandFolder(c, dirs[i]);
    const call = gitCall(c.words);
    if (call?.sub === 'mv') {
      const paths = call.args.filter((a) => !a.startsWith('-')).map((p) => resolve(folder, p));
      if (paths.length >= 2) {
        const dest = paths.pop();
        for (const src of paths) {
          const to = paths.length > 1 || isDir(dest) ? resolve(dest, basename(src)) : dest;
          if (relOf(src) && relOf(to)) moved.push([relOf(src), relOf(to)]);
        }
        continue;
      }
    }
    for (const w of commandWrites(c, (p) => Boolean(relOf(resolve(folder, p))))) {
      const rel = relOf(resolve(folder, w.path));
      if (w.how === 'git rm') removed.push(rel);
      else if (isAnalysed(rel, config) && !unread.some((u) => u.rel === rel)) unread.push({ rel, how: w.how });
    }
  }
  if (unread.length) {
    logFriction(root, { gate: 'weakening', kind: 'separate', files: unread.map((u) => u.rel), source: 'claude' });
    process.stderr.write(
      '[kaizen] Commit stopped: this command changes files the no-weakening check reads, then commits them in the same call:\n' +
        `${unread.map((u) => `  ${u.rel} (${u.how})`).join('\n')}\n` +
        'The check runs before the command, so it cannot see those changes. Run the change in a separate Bash call (or with\n' +
        'the Edit tool), then commit in another one: the commit is checked as it will be recorded.\n',
    );
    process.exit(2);
  }
  const findings = findWeakening(commitChanges(root, { ...planInRepo(root, plan), removed, moved }, root), config);
  if (!findings.length) process.exit(0);

  const key = `weakening:${session}:${fingerprint(findings)}`;
  if (!gateOffer(root, key)) {
    logFriction(root, { gate: 'weakening', kind: 'asked', kinds: kinds(findings), files: filesOf(findings), findings: findings.length, source: 'claude' });
    process.stderr.write(
      `[kaizen] Commit stopped: it weakens verification (${findings.length} finding(s)).\n${list(findings)}\n` +
        INSTEAD +
        '  - If weakening is really intended (a feature removed with its tests, a threshold the team lowered), that is the\n' +
        '    user\'s call. Ask them now with AskUserQuestion (in their language), restoring first:\n' +
        '      1. "Restore the checks (Recommended)" — undo the weakening, then commit;\n' +
        '      2. "Commit as is" — rerun the same commit: Claude Code will ask them to confirm it.\n' +
        'Non-interactive or autonomous flow: nobody to ask — restore the checks. False positive: the user can add the path\n' +
        'to `weakening.ignore` in .kaizen/config.json.\n',
    );
    process.exit(2);
  }
  logFriction(root, { gate: 'weakening', kind: input.permission_mode === 'bypassPermissions' ? 'refused' : 'confirm_asked', kinds: kinds(findings), files: filesOf(findings), findings: findings.length, source: 'claude' });
  askUser(
    input,
    `[kaizen] This commit weakens verification (${kinds(findings).join(', ')}). Claude asked you first; approve only if it is intended.`,
    'Restore the weakened checks, then commit.',
    '[kaizen] If the user declined, restore what was weakened (tests, assertions, thresholds, CI), then commit again.',
  );
} catch (err) {
  if (err?.code === 'KAIZEN_UNREADABLE') {
    // Where the gate is on: the repository Claude runs in (the commit's own could not be read).
    const { existsSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { loadConfig, refuseUnreadable, repoRoot } = await import('./lib.mjs');
    const root = repoRoot(input.cwd || process.cwd());
    if (root && existsSync(join(root, '.kaizen', 'config.json')) && loadConfig(root).weakening.enabled !== false) refuseUnreadable(root, 'weakening', err);
    process.exit(0);
  }
  process.stderr.write(`[kaizen] weakening-gate: ${err.message} — let through.\n`);
  process.exit(0);
}
