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
const TAMPER = /(reviews|review-pending|hooks-seen|push-offers|phase|gate-offers|session-edits)\.json|review-hooks\.mjs/;
// The frozen contract is opened by the user only (a typed /kaizen:spec, or `contract open` in a terminal);
// the gates' private modes and offers are the hooks' own: Claude running them is refused.
// A script calling the state writers (setPhase, writeState, gateOffer) directly is refused too. The cheap
// tests (independent, linear: this runs on every Bash command) only say "maybe"; shell.mjs
// callsGateState reads the command one simple command at a time (quotes, ${K}, here-documents,
// bash -c), so a commit message or a grep naming them is not a call.
const isBash = !input.tool_name || input.tool_name === 'Bash';
// Where the state lives (lib.mjs stateDirs, 1.5.0): `.git/kaizen/state/` and its `branches/` (the common
// directory's, even from a linked worktree), Kaizen ≤ 1.4's `.kaizen/state/` (a file forged there would be
// migrated in), and a `state.dir` / KAIZEN_STATE_DIR of the user's, checked below once the root is known.
// The flattened command drops backslashes: `kaizen\state` reads `kaizenstate`.
const stateWrite = input.tool_name === 'Bash'
  ? TAMPER.test(flat) && /\.kaizen|kaizen[\\/]?state|review-hooks\.mjs/.test(flat)
  : /(^|[\\/])\.?kaizen[\\/]state[\\/]/.test(filePath) && TAMPER.test(filePath);
const maybeCustomState = !stateWrite && TAMPER.test(input.tool_name === 'Bash' ? flat : filePath);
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

// A gate state file inside the folders this checkout's state really uses (a custom state.dir included).
async function inStateDirs(root) {
  const { resolve, sep } = await import('node:path');
  const { stateDirs } = await import('./lib.mjs');
  const d = stateDirs(root);
  const dirs = [d.shared, d.worktree];
  const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  if (input.tool_name === 'Bash') return dirs.some((x) => flat.includes(flatCommand(x)) || flat.includes(x.split(sep).join('/')));
  const file = norm(resolve(input.cwd || root, filePath));
  return dirs.some((x) => file.startsWith(norm(resolve(x)) + sep));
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
  const tamper = stateWrite || (maybeCustomState && (await inStateDirs(root))) || (maybeCall && (await import('./shell.mjs')).callsGateState(command));
  if (tamper) {
    logFriction(root, { gate: 'state', kind: 'refused', source: 'claude' });
    process.stderr.write(
      '[kaizen] Kaizen\'s gate state (reviews.json, review-pending.json, hooks-seen.json, push-offers.json, phase.json, ' +
        'gate-offers.json, session-edits.json) is only written by the hooks, and the frozen contract is only opened by the user. ' +
        'To read the state: `review status`, `contract status`. To push without a review: push, and the user confirms it in Claude Code\'s prompt. ' +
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
