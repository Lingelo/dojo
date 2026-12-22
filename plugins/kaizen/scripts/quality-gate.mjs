#!/usr/bin/env node
// Kaizen — Stop hook: Claude does not end a turn on red checks after editing code.
//
// Turned on by post-edit.mjs as soon as this session edits a code file in a Kaizen repo; nothing to
// run, no skill to remember. At the end of each turn it runs the verification (targeted when
// `gate.targeted` is set): green → the gate turns itself off; red → the turn is blocked (exit 2, the
// report goes back to Claude) up to `gate.max_blocks` times in a row, then it lets the turn end while
// saying so, so that a failure out of reach never traps the session.
// The gate belongs to the session that edited: another session open on the same repo is not concerned.
// Checks fit within `gate.budget_seconds`, under the hook timeout (900 s).
// With `models.enabled`, from block `models.escalate_after` on, the report also asks Claude to escalate:
// a subagent on `models.escalate_to` (Opus) at `models.escalate_effort` (high) — the Agent tool's `model` and
// `effort` parameters — finds the root cause before the next attempt.
// A hook cannot change the session's model; it can only say so. The first escalation is logged
// (`escalated` in friction.jsonl) to measure how often a cheaper build model needs help.

import { existsSync, readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { changedFiles, git, loadConfig, logFriction, repoRoot, runVerify, stateFile as stateFileOf, withFiles, worktreeTree, writeState } from './lib.mjs';

let input = {};
try {
  input = JSON.parse(readFileSync(0, 'utf8') || '{}');
} catch {}

const root = repoRoot(input.cwd || process.cwd());
if (!root) process.exit(0);
const stateFile = stateFileOf(root, 'gate.json');
if (!existsSync(stateFile)) process.exit(0);

let state;
try {
  state = JSON.parse(readFileSync(stateFile, 'utf8'));
} catch {
  process.exit(0);
}
if (!state?.active) process.exit(0);
if (state.session && input.session_id && state.session !== input.session_id) process.exit(0);

const config = loadConfig(root);
const off = () => rmSync(stateFile, { force: true });
// The last result of the gate on this branch (quality.json, branch scope): `kaizen evidence` reads it after
// gate.json is gone, and trusts it only for the content it ran on (`tree`: committed and uncommitted, as a
// review records it) — the same content as HEAD, or it reports `unknown`. Never throws: recording must not
// change what the gate decides.
// The tree costs a `git add -A` on a copy of the index: skipped when the checks left less than two minutes
// of the hook's 900 s (no tree: `evidence` says `unknown`), so it never makes the hook miss its decision.
const started = Date.now();
const record = (last, blocks) => {
  try {
    let tree = null;
    try {
      if (Date.now() - started < 780 * 1000) tree = worktreeTree(root);
    } catch {}
    writeState(root, 'quality.json', { last, blocks, tree, head: git(root, ['rev-parse', 'HEAD'], { allowFail: true }), session: input.session_id || null, at: new Date().toISOString() });
  } catch {}
};
if (config.gate.enabled === false) {
  off();
  process.exit(0);
}

// A session left with a red gate must not keep it forever.
const maxAgeMs = Number(config.gate.max_age_hours ?? 24) * 3600 * 1000;
if (state.since && Date.now() - Date.parse(state.since) > maxAgeMs) {
  off();
  process.stderr.write(`[kaizen] Quality gate expired (on since ${state.since}): off.\n`);
  process.exit(0);
}

// Targeted checks (gate.targeted, with {files}): only what the branch touches.
const overrides = {};
const targeted = Object.entries(config.gate.targeted || {}).filter(([, cmd]) => cmd);
if (targeted.length) {
  const files = changedFiles(root);
  for (const [name, cmd] of targeted) overrides[name] = files.length ? withFiles(cmd, files) : '';
}
const results = runVerify(root, { budgetSeconds: Number(config.gate.budget_seconds ?? 840), overrides });
const failed = results.filter((r) => !r.ok);
if (!failed.length) {
  const skipped = results.filter((r) => r.skipped).map((r) => r.name);
  if (skipped.length) process.stderr.write(`[kaizen] Quality gate budget exhausted: ${skipped.join(', ')} not run — run \`verify\` before pushing.\n`);
  // A check the budget skipped was not seen green.
  record(skipped.length ? 'unknown' : 'green', state.blocks || 0);
  // Green after a block (1.7.0): the failure was fixed — `kaizen learn suggest` reads it as the candidate's proof.
  if (!skipped.length && state.blocks) logFriction(root, { gate: 'quality', kind: 'cleared', checks: state.last_checks || [], blocks: state.blocks, ...(state.last_signature ? { signature: state.last_signature } : {}) });
  off();
  process.exit(0);
}

const max = Number(config.gate.max_blocks ?? 3);
const blocks = (state.blocks || 0) + 1;
const checks = failed.map((r) => r.name);
// What failed (1.7.0): the first failing line of the checks' output and its signature (the same failure, the
// same signature, whatever the numbers and folders in it), and the files the branch changes — for
// `kaizen learn suggest`: blocked twice on one signature is a lesson candidate. Never stops the decision.
let cause = {};
try {
  const { failureLine, failureSignature } = await import('./learn.mjs');
  const line = failureLine(failed.map((r) => r.output).join('\n'), root);
  cause = { signature: failureSignature(checks, line), line, files: changedFiles(root).slice(0, 20) };
} catch {}
// Released (max_blocks reached) or blocked: red either way, recorded once the decision is written.
if (blocks > max) {
  off();
  logFriction(root, { gate: 'quality', kind: 'released', checks, ...cause });
  record('red', max);
  process.stderr.write(
    `[kaizen] Quality gate: ${failed.length} check(s) still red after ${max} attempts — letting you finish.\n` +
      'Tell the user explicitly what is still red and why, without claiming the work is verified.\n',
  );
  process.exit(0);
}
writeState(root, 'gate.json', { ...state, blocks, last_failure: new Date().toISOString(), last_checks: checks, ...(cause.signature ? { last_signature: cause.signature } : {}) });
logFriction(root, { gate: 'quality', kind: 'blocked', checks, ...cause });
record('red', blocks);

const escalateAfter = Number(config.models?.escalate_after);
const escalate = config.models?.enabled === true && escalateAfter > 0 && blocks >= escalateAfter;
const escalateTo = String(config.models?.escalate_to || 'opus');
const escalateEffort = config.models?.escalate_effort || null;
if (escalate && blocks === escalateAfter) logFriction(root, { gate: 'quality', kind: 'escalated', checks, blocks, ...(cause.signature ? { signature: cause.signature } : {}) });

const report = failed.map((r) => `✘ ${r.name} — \`${r.command}\` (exit ${r.exit})\n${r.output.split('\n').slice(-25).join('\n')}`).join('\n\n');
process.stderr.write(
  `[kaizen] Quality gate (${blocks}/${max}): code was edited and the checks are red.\n\n${report}\n\n` +
    'Fix the root cause (never by skipping or weakening a test), then finish. If the failure is outside what ' +
    `you were asked to do, run \`node "${fileURLToPath(new URL('./kaizen.mjs', import.meta.url))}" gate off\` and explain why to the user.\n` +
    (escalate
      ? `\nEscalate (blocked ${blocks} times): unless this session already runs on ${escalateTo}, before the next attempt start a subagent with the Agent tool's ` +
        `\`model: "${escalateTo}"\`${escalateEffort ? ` and \`effort: "${escalateEffort}"\`` : ''} parameters, ` +
        'give it this report and the files you changed, and ask it for the root cause and the fix — then apply it here. ' +
        `Or suggest the user turn on an advisor (\`/advisor ${escalateTo}\`).\n`
      : ''),
);
process.exit(2);
