// Shared test tools: throwaway git repos and running the CLI.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), '..');
export const CLI = join(PLUGIN, 'scripts', 'kaizen.mjs');
export const GATE = join(PLUGIN, 'scripts', 'quality-gate.mjs');
export const REVIEW_GATE = join(PLUGIN, 'scripts', 'review-gate.mjs');
export const REVIEW_HOOKS = join(PLUGIN, 'scripts', 'review-hooks.mjs');
export const FAKE_GH = join(PLUGIN, 'tests', 'fixtures', 'fake-gh.mjs');

export function tempRepo(files = {}, { branch = 'main', commit = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'kaizen-test-'));
  execFileSync('git', ['init', '-q', '-b', branch], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
  execFileSync('git', ['config', 'commit.gpgsign', 'false'], { cwd: dir });
  writeFiles(dir, files);
  if (commit && Object.keys(files).length) gitc(dir, ['add', '-A'], ['commit', '-qm', 'chore: init']);
  return dir;
}

export function writeFiles(dir, files) {
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
  }
}

export function gitc(dir, ...cmds) {
  for (const args of cmds) execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
}

export function cli(dir, args, { env = {}, input } = {}) {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, ...env }, input });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {}
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, json };
}

export function cleanup(dir) {
  // On Windows, a process killed by a timeout may survive a few seconds and lock the folder (EBUSY):
  // retry rather than fail.
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

export const POST_EDIT = join(PLUGIN, 'scripts', 'post-edit.mjs');

// Where a state file of a test repo lives (lib.mjs stateFile: shared, per-branch or per-checkout scope).
// A test that seeds `.kaizen/state/<file>` (Kaizen ≤ 1.4's place) exercises the migration on first use.
export { stateFile as statePath } from '../scripts/lib.mjs';

// Runs a hook script with a JSON payload on stdin, like Claude Code does.
export function hook(script, payload, args = []) {
  const r = spawnSync(process.execPath, [script, ...args], { input: JSON.stringify(payload), encoding: 'utf8' });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {}
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, json };
}

// agent-skills' code-reviewer persona returning a review (PostToolUse on the Agent tool).
export function personaReview(dir, text = '## Review Summary\n\n**Verdict:** APPROVE\n\n### Critical Issues\n- None\n', session = 'S1') {
  return hook(REVIEW_HOOKS, { cwd: dir, session_id: session, tool_name: 'Agent', tool_input: { subagent_type: 'kaizen:code-reviewer', prompt: 'Review the branch' }, tool_response: { content: [{ type: 'text', text }] } }, ['--evidence']);
}
