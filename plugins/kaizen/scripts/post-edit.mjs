#!/usr/bin/env node
// Kaizen — PostToolUse hook on file edits (Write, Edit, MultiEdit, NotebookEdit). Two jobs, no blocking:
//
// 1. Quality gate on: a code file was edited in this session, so the Stop hook (quality-gate.mjs) will
//    not let the turn end while the checks are red. No command to run, no skill to remember: editing
//    code is what turns it on (Markdown, `.kaizen/` and agent-skills' planning files do not).
// 2. Learnings read back: when agent-skills' spec or plan is written (`SPEC.md`, `docs/SPEC.md`, a delta
//    `SPEC-<change>.md`, Markdown under `spec/`, `tasks/plan.md`, `tasks/todo.md`), the learnings matching
//    it are added to Claude's context, once per version of the file; when any other file is edited, the
//    learnings whose `files` globs match it, once per session. With the spec or the plan, the criteria
//    that have no `verify:` line (1.6.0); with another file that `risk.hints` point at while the tier is
//    not critical, a reminder that the spec's author decides the tier (once per session and file).
// 3. Frozen contract and no weakening: a code file edited freezes the contract again (the build has
//    started, scripts/contract.mjs), and every file the session edits is kept in session-edits.json for
//    the no-weakening Stop hook (weakening-gate.mjs --stop).
// Always exit 0. Inactive outside a Kaizen repo (.kaizen/config.json).

import { readFileSync } from 'node:fs';

let input = {};
try {
  input = JSON.parse(readFileSync(0, 'utf8') || '{}');
} catch {}
const file = String(input.tool_input?.file_path || input.tool_input?.notebook_path || '');
if (!file) process.exit(0);

const TASKS = /(^|\/)tasks\/(plan|todo)\.md$/;
const NOT_CODE = /\.(md|mdx|txt|rst|adoc)$|(^|[\\/])\.kaizen[\\/]|(^|[\\/])(CHANGELOG|LICENSE)(\.\w+)?$/i;

try {
  const { createHash } = await import('node:crypto');
  const { existsSync } = await import('node:fs');
  const { isAbsolute, join } = await import('node:path');
  const { loadConfig, readState, repoRelative, repoRoot, writeState } = await import('./lib.mjs');
  const root = repoRoot(input.cwd || process.cwd());
  if (!root || !existsSync(join(root, '.kaizen', 'config.json'))) process.exit(0);
  const relFile = repoRelative(root, file, input.cwd || root);
  // Outside the repository (another folder, another Windows drive): not this repository's code.
  if (!relFile || relFile.startsWith('..') || isAbsolute(relFile)) process.exit(0);

  const { hintedFiles, isSpecFile, readRisk, riskOf } = await import('./agentskills.mjs');
  // One message per edit: Claude Code reads one JSON from stdout.
  const say = (parts) => {
    if (parts.length) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: parts.join('\n\n') } }));
  };
  if (isSpecFile(relFile) || TASKS.test(relFile)) {
    const text = existsSync(join(root, relFile)) ? readFileSync(join(root, relFile), 'utf8') : '';
    const hash = createHash('sha1').update(text).digest('hex').slice(0, 12);
    const seen = readState(root, 'learnings-seen.json', {});
    if (text && seen[relFile] !== hash) {
      seen[relFile] = hash;
      writeState(root, 'learnings-seen.json', seen);
      const parts = [];
      const { searchLearnings, termsOf } = await import('./learnings.mjs');
      // The headings and the first lines carry the topic; the whole file would match everything.
      const topic = text.split('\n').filter((l) => /^#{1,3} /.test(l) || /^\*\*(Description|Objective)/i.test(l)).join(' ');
      const found = searchLearnings(root, termsOf(topic || text.slice(0, 2000)), { limit: 5 });
      if (found.length) {
        const list = found.map((l) => `- ${l.path} — ${l.title}`).join('\n');
        parts.push(
          `[kaizen] Learnings of this repository that match ${relFile}:\n${list}\n` +
            `Read the ones that apply before going on, and cite them in ${relFile.startsWith('tasks/') ? relFile : 'tasks/plan.md'} (path) where they change a decision, a task or a test.`,
        );
      }
      // Executable criteria (1.6.0): the criteria without a `verify` line — this spec's, or for the plan the
      // spec in effect's and the tasks'. Whether learnings matched or not.
      const config = loadConfig(root);
      let lacking = [];
      const rk = riskOf(root, config);
      let tier = rk.tier;
      if (isSpecFile(relFile)) {
        const { contractOf } = await import('./contract.mjs');
        lacking = (contractOf(relFile, text, config)?.checks || []).filter((c) => !c.verify).map((c) => c.text);
        const r = readRisk(text);
        tier = r.invalid !== null ? 'critical' : r.declared || rk.default;
      } else {
        const { readCriteria } = await import('./criteria.mjs');
        lacking = readCriteria(root, config).list.filter((c) => !c.verify).map((c) => (c.source === 'tasks' ? `[task ${c.task ?? '?'}] ${c.text}` : c.text));
      }
      if (lacking.length) {
        const cut = (s) => (s.length > 120 ? `${s.slice(0, 117)}…` : s);
        parts.push(
          `[kaizen] ${lacking.length} criterion/criteria with no verify command (${tier === 'critical' ? 'risk critical: required for evidence.ready' : `risk ${tier}: optional, the factory reads them`}):\n` +
            `${lacking.slice(0, 8).map((t) => `- ${cut(t)}`).join('\n')}${lacking.length > 8 ? `\n- … and ${lacking.length - 8} more` : ''}\n` +
            'Under each one a command can check, add a line indented by two spaces, not a list item: verify: `<command>` (the command in single backticks). ' +
            '`kaizen criteria --run` runs them. Adding a verify line is free while the contract is frozen.',
        );
      }
      say(parts);
    }
    process.exit(0);
  }

  const parts = [];
  // A learning about this very file: once per session and learning.
  const { learningsForFile } = await import('./learnings.mjs');
  const session = input.session_id || null;
  const seen = readState(root, 'learnings-seen.json', {});
  const fresh = learningsForFile(root, relFile).filter((l) => seen[`${session}:${l.rel}`] === undefined);
  for (const l of fresh) seen[`${session}:${l.rel}`] = 1;
  if (fresh.length) parts.push(`[kaizen] Learnings about ${relFile}:\n${fresh.map((l) => `- ${l.rel} — ${l.data.title}`).join('\n')}\nRead them before changing this file further.`);
  // A file the risk hints point at, edited below critical (1.6.0): once per session and file — a warning,
  // never a reclassification (raising the tier is the spec author's, a contract change).
  const config = loadConfig(root);
  const hintKey = `${session}:risk-hint:${relFile}`;
  if (seen[hintKey] === undefined && hintedFiles([relFile], config.risk.hints).length) {
    const rk = riskOf(root, config);
    if (rk.tier !== 'critical') {
      seen[hintKey] = 1;
      parts.push(
        `[kaizen] ${relFile} looks security-sensitive (risk.hints) while the risk is ${rk.tier} (${rk.declared ? rk.spec : 'risk.default'}). ` +
          'If this change handles authentication, payment, credentials, cryptography or personal data, tell the user: the spec should say `Risk: critical` ' +
          '(a contract change — they decide). Otherwise go on.',
      );
    }
  }
  if (fresh.length || seen[hintKey] === 1) writeState(root, 'learnings-seen.json', seen);
  say(parts);

  // The files this session edited: the no-weakening Stop hook only reads those (another session's or the
  // user's own work in progress is not this turn's).
  if (!/(^|\/)\.kaizen\//.test(relFile) && session) {
    const edits = readState(root, 'session-edits.json', {});
    const mine = edits[session] || { files: [] };
    if (!mine.files.includes(relFile)) {
      edits[session] = { files: [...mine.files, relFile].slice(-500), at: new Date().toISOString() };
      const kept = Object.entries(edits).sort((a, b) => String(b[1].at).localeCompare(String(a[1].at))).slice(0, 20);
      writeState(root, 'session-edits.json', Object.fromEntries(kept));
    }
  }

  if (NOT_CODE.test(relFile)) process.exit(0);
  // Code edited: the build has started, the contract opened by /kaizen:spec or plan freezes again.
  const { freezeOnCodeEdit } = await import('./contract.mjs');
  freezeOnCodeEdit(root, session);
  if (loadConfig(root).gate.enabled === false) process.exit(0);
  const gate = readState(root, 'gate.json', null);
  if (!gate?.active || gate.session !== session) {
    writeState(root, 'gate.json', { active: true, session, since: new Date().toISOString(), blocks: 0, files: [relFile] });
  } else if (!gate.files?.includes(relFile)) {
    writeState(root, 'gate.json', { ...gate, files: [...(gate.files || []), relFile].slice(-200) });
  }
} catch (err) {
  process.stderr.write(`[kaizen] post-edit: ${err.message}\n`);
}
process.exit(0);
