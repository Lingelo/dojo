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
//              Whatever the phase, an edit of .kaizen/config.json or config.local.json that loosens a gate
//              (one turned off, a path ignored, a verify command changed — contract.mjs configLoosening)
//              is stopped the same way: the gates' configuration is the user's.
//   --phase    UserPromptExpansion on a /kaizen: command typed by the user: /kaizen:spec, plan and
//              constraints open the contract for the session, the build, test and review commands
//              freeze it (scripts/contract.mjs). Claude cannot type a command: only the user opens it.
//
// What is frozen and why: docs/concepts/gates.md. Only active in a Kaizen repository with
// `contract.enabled` (default). Any internal error lets the tool through: a broken gate never blocks work —
// but a command that cannot be read within the budget (shell.mjs armReadBudget) is blocked: a hook killed
// by its timeout would let it through unseen.

import { readFileSync } from 'node:fs';

let input = {};
try {
  input = JSON.parse(readFileSync(0, 'utf8') || '{}');
} catch {}

const mode = process.argv.includes('--phase') ? 'phase' : 'pre';
const tool = String(input.tool_name || '');
if (mode === 'pre' && !['Write', 'Edit', 'MultiEdit', 'Bash'].includes(tool)) process.exit(0);
// Cheap filter before the analysis (this runs on every Bash command): no redirection, no command that
// writes or runs a script, no .kaizen — nothing to read. Read on the command flattened as the reader reads
// it (shell.mjs flatCommand: quotes, `$`, backslashes, line continuations dropped): `r''m SPEC.md` passes.
const WRITERISH = /[>]|\.kaizen|\b(sed|perl|ruby|awk|mv|cp|install|ln|rsync|rm|rmdir|tee|truncate|unlink|shred|dd|git|node|deno|bun|python[\d.]*|php|sh|bash|zsh|dash|ksh|ash|eval)\b/i;
const { armReadBudget, flatCommand } = await import('./shell.mjs');
if (mode === 'pre' && tool === 'Bash' && !WRITERISH.test(flatCommand(input.tool_input?.command))) process.exit(0);

try {
  const { createHash } = await import('node:crypto');
  const { existsSync } = await import('node:fs');
  const { isAbsolute, join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const { askUser, gateOffer, loadConfig, logFriction, mergeConfig, repoRelative, repoRoot, verifyCommands } = await import('./lib.mjs');
  const { bashWritesIn } = await import('./shell.mjs');
  // Each command read in its own folder (cd, pushd, subshells, git -C): paths come back absolute.
  const bashWrites = (c, isProtected) => bashWritesIn(c, cwd, isProtected);
  const { CONFIG_FILES, applyEdit, configLoosening, contractChange, contractKind, contractOf, phaseForCommand, phaseOf, setPhase } = await import('./contract.mjs');
  const cwd = input.cwd || process.cwd();
  const root = repoRoot(cwd);
  if (!root || !existsSync(join(root, '.kaizen', 'config.json'))) process.exit(0);
  const config = loadConfig(root);
  const session = input.session_id || null;

  if (mode === 'phase') {
    const phase = config.contract.enabled !== false && phaseForCommand(input.command_name);
    if (phase && session) setPhase(root, session, phase, String(input.command_name).replace(/^\//, ''));
    process.exit(0);
  }

  const relOf = (p) => {
    const rel = repoRelative(root, p, cwd);
    return !rel || rel.startsWith('..') || isAbsolute(rel) ? null : rel.split('\\').join('/');
  };
  const read = (rel) => (existsSync(join(root, rel)) ? readFileSync(join(root, rel), 'utf8') : null);
  const hash = (s) => createHash('sha1').update(s).digest('hex').slice(0, 12);
  const quote = (list, sign) => list.slice(0, 8).map((i) => `  ${sign} "${i.length > 140 ? `${i.slice(0, 137)}…` : i}"`).join('\n') + (list.length > 8 ? `\n  … and ${list.length - 8} more` : '');
  const command = tool === 'Bash' ? String(input.tool_input?.command || '') : '';
  const kaizen = fileURLToPath(new URL('./kaizen.mjs', import.meta.url));

  // Stopped once (Claude asks the user), the same change retried asks the user in Claude Code's prompt.
  const stop = ({ key, rel, contract, via, first, confirm, safe, context }) => {
    key = `${session}:${key}`; // the offer belongs to the session that was stopped
    if (!gateOffer(root, key)) {
      logFriction(root, { gate: 'contract', kind: 'asked', file: rel, contract, via, source: 'claude' });
      process.stderr.write(first);
      process.exit(2);
    }
    logFriction(root, { gate: 'contract', kind: input.permission_mode === 'bypassPermissions' ? 'refused' : 'confirm_asked', file: rel, contract, source: 'claude' });
    askUser(input, confirm, safe, context);
  };

  // --- Kaizen's configuration: whatever the phase, and with the contract off (it guards every gate). ---
  // The files, and the folders holding them (`rm -rf .kaizen` turns every gate off too).
  const isConfig = (p) => {
    const r = (relOf(p) || '').replace(/\/+$/, '');
    return Boolean(r) && CONFIG_FILES.some((f) => f === r || f.startsWith(`${r}/`));
  };
  let loosened = null;
  let configRel = null;
  if (tool === 'Bash') {
    armReadBudget(); // each reading of the command has its own budget
    const writes = bashWrites(command, isConfig);
    if (writes.length) {
      configRel = relOf(writes[0].path);
      loosened = [`written by a shell command (${writes[0].how}) — cannot be checked key by key`];
    }
  } else {
    const rel = relOf(String(input.tool_input?.file_path || ''));
    if (rel && CONFIG_FILES.includes(rel)) {
      const after = applyEdit(read(rel), tool, input.tool_input);
      if (after !== null) {
        configRel = rel;
        const other = CONFIG_FILES.find((f) => f !== rel);
        try {
          // As loadConfig reads it: an empty file or `null` is the defaults.
          const parse = (t) => {
            const v = t === null || !t.trim() ? null : JSON.parse(t);
            return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
          };
          const next = { [rel]: parse(after), [other]: parse(read(other)) };
          loosened = configLoosening(config, mergeConfig(next['.kaizen/config.json'], next['.kaizen/config.local.json']), (c) => verifyCommands(root, c).commands);
        } catch {
          loosened = ['the file would not be valid JSON — every Kaizen gate turns off with an unreadable configuration'];
        }
        if (!loosened.length) loosened = null;
      }
    }
  }
  if (loosened) {
    stop({
      key: `config:${configRel}:${hash(tool === 'Bash' ? command : JSON.stringify(input.tool_input || {}))}`,
      rel: configRel,
      contract: 'config',
      via: tool === 'Bash' ? 'bash' : tool,
      first:
        `[kaizen] ${configRel} configures the gates that check this work, and this ${tool === 'Bash' ? 'command' : 'edit'} loosens them:\n` +
        `${loosened.map((l) => `  - ${l}`).join('\n')}\n` +
        'What to do instead:\n' +
        '  - Leave the gate as it is and fix what it reports (a false positive: say so to the user, with the finding).\n' +
        `  - Tightening a gate and the other keys are free${tool === 'Bash' ? ' with the Edit tool' : ''}.\n` +
        '  - Loosening one is the user\'s call. Ask them now with AskUserQuestion (in their language):\n' +
        '      1. "Keep the gate (Recommended)";\n' +
        '      2. "Loosen it" — retry the same change: Claude Code will ask them to confirm it.\n' +
        'Non-interactive or autonomous flow: nobody to ask — keep the configuration and report the conflict.\n',
      confirm: `[kaizen] Loosen Kaizen's gates in ${configRel} (${loosened.join('; ')})? Claude asked you first; approve only if you chose it.`,
      safe: 'Keep the configuration; the user edits it themselves if they want the gate off.',
      context: '[kaizen] If the user declined, the gates stay as they are: fix what they report, or report why it cannot be fixed.',
    });
  }

  // --- The contract ------------------------------------------------------------------------------------
  if (config.contract.enabled === false) process.exit(0);
  const phase = phaseOf(root, session);
  // /kaizen:constraints writes CONSTRAINTS.md: it opens that file, not the spec nor the tasks.
  const constraintsOnly = phase.phase === 'open' && phase.scope === 'session' && /:constraints$/.test(phase.by || '');
  if (phase.phase === 'open' && !constraintsOnly) process.exit(0);
  const frozenKind = (r) => {
    const k = contractKind(r, config);
    return k && !(constraintsOnly && k === 'constraints') ? k : null;
  };
  const WHAT = { spec: 'success criteria', tasks: 'acceptance criteria', constraints: 'quality bar', frozen: 'frozen file' };

  let rel = null;
  let detail = '';
  let key = null;
  if (tool === 'Bash') {
    armReadBudget();
    const writes = bashWrites(command, (p) => {
      const r = relOf(p);
      return Boolean(r && frozenKind(r) && contractOf(r, read(r), config));
    });
    if (!writes.length) process.exit(0);
    rel = relOf(writes[0].path);
    detail = writes.map((w) => `  ${relOf(w.path)} (${w.how})`).join('\n');
    key = `contract:bash:${hash(command)}`;
  } else {
    const file = String(input.tool_input?.file_path || '');
    rel = file && relOf(file);
    if (!rel || !frozenKind(rel)) process.exit(0);
    const before = read(rel);
    const after = applyEdit(before, tool, input.tool_input);
    if (after === null) process.exit(0);
    const change = contractChange(rel, before, after, config);
    if (!change) process.exit(0);
    detail = [change.removed.length && `${quote(change.removed, '-')}`, change.added.length && quote(change.added, '+')].filter(Boolean).join('\n');
    const next = contractOf(rel, after, config);
    key = `contract:${rel}:${hash(JSON.stringify([next?.items || [], next?.risk ?? null, next?.checks ?? null]))}`;
  }
  const viaBash = tool === 'Bash';
  const kind = contractKind(rel, config);
  const what = `${rel} (${WHAT[kind]})`;
  stop({
    key,
    rel,
    contract: kind,
    via: viaBash ? 'bash' : tool,
    first:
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
    confirm: `[kaizen] Change the frozen contract ${what} while building? Claude asked you first; approve only if the criterion itself was wrong.`,
    safe: `Keep the contract, or the user types /kaizen:spec (or runs \`node "${kaizen}" contract open\` in a terminal) and Claude retries.`,
    context: '[kaizen] If the user declined, the contract stands: make the code meet it, or report why it cannot.',
  });
} catch (err) {
  const { isUnreadable, refuseUnreadable, repoRoot } = await import('./lib.mjs');
  if (isUnreadable(err)) refuseUnreadable(repoRoot(input.cwd || process.cwd()), 'contract', err);
  process.stderr.write(`[kaizen] contract-gate: ${err.message} — let through.\n`);
  process.exit(0);
}
