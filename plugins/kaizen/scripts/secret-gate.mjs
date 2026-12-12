#!/usr/bin/env node
// Kaizen — PreToolUse hook (Bash): no secret in a commit Claude makes.
//
// Before `git commit` runs, scans what it is about to record — the index, plus the changes a `git add`
// earlier in the same command, `commit -a` or commit paths will bring in — for ~30 kinds of keys and
// tokens (scripts/secrets.mjs). Also refuses `--no-verify`: the repo's own commit hooks are not
// Claude's to skip. Active in every git repo (not only Kaizen-initialized ones), unless
// `secrets.scan: false` in .kaizen/config.json. Exit 2 = block. Any internal error lets the command
// through: a broken gate must never block the work — but a command that cannot be read within the
// budget (shell.mjs armReadBudget) is blocked: a hook killed by its timeout would let it through unseen.

import { readFileSync } from 'node:fs';

let input = {};
try {
  input = JSON.parse(readFileSync(0, 'utf8') || '{}');
} catch {}

const command = String(input.tool_input?.command || '');
if (input.tool_name && input.tool_name !== 'Bash') process.exit(0);
// Cheap filter before the analysis (this hook sees every Bash command; it saves ~15 ms of imports and
// reading): the command flattened as the reader reads it — `Git commit`, `git com''mit` pass.
const { armReadBudget, mayCommit } = await import('./shell.mjs');
if (!mayCommit(command)) process.exit(0);
const cwd = input.cwd || process.cwd();

try {
  const { commitPlan, formatFindings, scan } = await import('./secrets.mjs');
  // Paths made absolute from the folder each command runs in (cd, git -C); the repository is the one
  // the commit runs in.
  armReadBudget();
  const plan = commitPlan(command, cwd);
  if (!plan.commit) process.exit(0);
  const { loadConfig, repoRoot } = await import('./lib.mjs');
  const root = repoRoot(plan.dir || cwd);
  if (!root) process.exit(0);
  const config = loadConfig(root);
  if (config.secrets.scan === false) process.exit(0);

  const { logFriction } = await import('./lib.mjs');
  if (plan.noVerify) {
    logFriction(root, { gate: 'secrets', kind: 'no_verify', source: 'claude' });
    process.stderr.write(
      '[kaizen] `git commit --no-verify` refused: the repo\'s commit hooks (lint, secrets, tests) are not skipped by Claude. ' +
        'Fix what the hook reports; if the user really wants to skip it, they run the commit themselves.\n',
    );
    process.exit(2);
  }

  // Repository-relative through real paths (macOS /var → /private/var, Windows short names).
  const { planInRepo } = await import('./lib.mjs');
  const findings = scan(root, { ...planInRepo(root, plan), ignore: config.secrets.ignore });
  if (!findings.length) process.exit(0);
  logFriction(root, { gate: 'secrets', kind: 'refused', findings: findings.length, source: 'claude' });
  process.stderr.write(
    `[kaizen] Commit refused: ${findings.length} possible secret(s) in the changes about to be committed.\n` +
      `${formatFindings(findings.slice(0, 20))}${findings.length > 20 ? `\n  … and ${findings.length - 20} more` : ''}\n` +
      'Remove the value from the code (environment variable, secret manager, untracked .env) and unstage it. ' +
      'If it was already pushed or shared, tell the user it must be rotated. ' +
      'False positive (test fixture, public key): ask the user — they can add the path to `secrets.ignore` in .kaizen/config.json. ' +
      'Never print the secret itself.\n',
  );
  process.exit(2);
} catch (err) {
  const { isUnreadable, loadConfig, refuseUnreadable, repoRoot } = await import('./lib.mjs');
  if (isUnreadable(err)) {
    // Where the gate is on: a git repository (the one Claude runs in: the commit's own could not be read)
    // whose configuration does not turn the scan off.
    const root = repoRoot(cwd);
    if (root && loadConfig(root).secrets.scan !== false) refuseUnreadable(root, 'secrets', err);
  }
  process.exit(0);
}
