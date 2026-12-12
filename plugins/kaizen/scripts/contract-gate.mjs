#!/usr/bin/env node
// Kaizen — the frozen contract. Two modes:
//
//   (default)  PreToolUse on Write, Edit, MultiEdit and Bash: while the contract is frozen, an edit that
//              removes or rewords a success criterion of the spec (SPEC.md, SPEC-<change>.md, spec/), an
//              acceptance criterion of tasks/, or changes CONSTRAINTS.md or a `contract.frozen` path, is
//              stopped once so Claude asks the user; the same change retried reaches Claude Code's
//              permission prompt, which only the user answers (refused in bypass mode). Write/Edit/
//              MultiEdit: the file after the edit is rebuilt and both contracts compared. Bash cannot be
//              simulated: a command that writes an existing contract file is stopped. Reading is free.
//   --phase    UserPromptExpansion on a /kaizen: command typed by the user: /kaizen:spec, plan and
//              constraints open the contract for the session, the build, test and review commands
//              freeze it (scripts/contract.mjs). Claude cannot type a command: only the user opens it.
//
// What is frozen and why: docs/concepts/gates.md. Only active in a Kaizen repository with
// `contract.enabled` (default). Any internal error lets the tool through: a broken gate never blocks work.

import { readFileSync } from 'node:fs';

let input = {};
try {
  input = JSON.parse(readFileSync(0, 'utf8') || '{}');
} catch {}

const mode = process.argv.includes('--phase') ? 'phase' : 'pre';
const tool = String(input.tool_name || '');
if (mode === 'pre' && !['Write', 'Edit', 'MultiEdit', 'Bash'].includes(tool)) process.exit(0);

try {
  const { createHash } = await import('node:crypto');
  const { existsSync } = await import('node:fs');
  const { isAbsolute, join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const { askUser, gateOffer, loadConfig, logFriction, repoRelative, repoRoot } = await import('./lib.mjs');
  const { applyEdit, bashWrites, contractChange, contractKind, contractOf, phaseForCommand, phaseOf, setPhase } = await import('./contract.mjs');
  const cwd = input.cwd || process.cwd();
  const root = repoRoot(cwd);
  if (!root || !existsSync(join(root, '.kaizen', 'config.json'))) process.exit(0);
  const config = loadConfig(root);
  if (config.contract.enabled === false) process.exit(0);
  const session = input.session_id || null;

  if (mode === 'phase') {
    const phase = phaseForCommand(input.command_name);
    if (phase && session) setPhase(root, session, phase, String(input.command_name).replace(/^\//, ''));
    process.exit(0);
  }

  if (phaseOf(root, session).phase === 'open') process.exit(0);

  const relOf = (p) => {
    const rel = repoRelative(root, p, cwd);
    return !rel || rel.startsWith('..') || isAbsolute(rel) ? null : rel;
  };
  const read = (rel) => (existsSync(join(root, rel)) ? readFileSync(join(root, rel), 'utf8') : null);
  const hash = (s) => createHash('sha1').update(s).digest('hex').slice(0, 12);
  const quote = (list, sign) => list.slice(0, 8).map((i) => `  ${sign} "${i.length > 140 ? `${i.slice(0, 137)}…` : i}"`).join('\n') + (list.length > 8 ? `\n  … and ${list.length - 8} more` : '');
  const WHAT = { spec: 'success criteria', tasks: 'acceptance criteria', constraints: 'quality bar', frozen: 'frozen file' };

  let rel = null;
  let detail = '';
  let key = null;
  let viaBash = false;
  if (tool === 'Bash') {
    const command = String(input.tool_input?.command || '');
    const writes = bashWrites(command, (p) => {
      const r = relOf(p);
      return Boolean(r && contractKind(r, config) && contractOf(r, read(r), config));
    });
    if (!writes.length) process.exit(0);
    rel = relOf(writes[0].path);
    viaBash = true;
    detail = writes.map((w) => `  ${relOf(w.path)} (${w.how})`).join('\n');
    key = `contract:bash:${hash(command)}`;
  } else {
    const file = String(input.tool_input?.file_path || '');
    rel = file && relOf(file);
    if (!rel || !contractKind(rel, config)) process.exit(0);
    const before = read(rel);
    const after = applyEdit(before, tool, input.tool_input);
    if (after === null) process.exit(0);
    const change = contractChange(rel, before, after, config);
    if (!change) process.exit(0);
    detail = [change.removed.length && `${quote(change.removed, '-')}`, change.added.length && quote(change.added, '+')].filter(Boolean).join('\n');
    key = `contract:${rel}:${hash(JSON.stringify(contractOf(rel, after, config)?.items || []))}`;
  }
  // The offer belongs to the session that was stopped: another session's retry is a new question.
  key = `${session}:${key}`;
  const kind = contractKind(rel, config);
  const what = `${rel} (${WHAT[kind]})`;

  if (!gateOffer(root, key)) {
    logFriction(root, { gate: 'contract', kind: 'asked', file: rel, contract: kind, via: viaBash ? 'bash' : tool, source: 'claude' });
    process.stderr.write(
      `[kaizen] Frozen contract: ${what} is what this work is graded on, and it is frozen while building.\n` +
        `${viaBash ? 'This command writes it:' : 'This edit changes it:'}\n${detail}\n` +
        'What to do instead:\n' +
        '  - Make the code meet the criterion as written. If it cannot, leave the criterion and tell the user why.\n' +
        `  - Ticking a box ([ ] → [x]) and adding a criterion are allowed${viaBash ? ' with the Edit tool (a Bash command cannot be checked line by line)' : ''}.\n` +
        '  - If the criterion itself is wrong, that is the user\'s call. Ask them now with AskUserQuestion (in their language):\n' +
        '      1. "Keep the contract (Recommended)" — the work adapts to it;\n' +
        '      2. "Change it" — retry the same change: Claude Code will ask them to confirm it.\n' +
        '    Or they reopen the contract by typing /kaizen:spec (or /kaizen:plan, /kaizen:constraints).\n' +
        'Non-interactive or autonomous flow: nobody to ask — keep the contract and report the conflict.\n',
    );
    process.exit(2);
  }
  logFriction(root, { gate: 'contract', kind: input.permission_mode === 'bypassPermissions' ? 'refused' : 'confirm_asked', file: rel, contract: kind, source: 'claude' });
  askUser(
    input,
    `[kaizen] Change the frozen contract ${what} while building? Claude asked you first; approve only if the criterion itself was wrong.`,
    `Keep the contract, or the user types /kaizen:spec (or runs \`node "${fileURLToPath(new URL('./kaizen.mjs', import.meta.url))}" contract open\` in a terminal) and Claude retries.`,
    '[kaizen] If the user declined, the contract stands: make the code meet it, or report why it cannot.',
  );
} catch (err) {
  process.stderr.write(`[kaizen] contract-gate: ${err.message} — let through.\n`);
  process.exit(0);
}
