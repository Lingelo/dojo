#!/usr/bin/env node
// Kaizen — end-to-end evaluations: each scenario prepares a trapped repo, runs a skill in a headless
// Claude Code session (`claude -p --plugin-dir`), then checks the result.
//
//   node evals/run.mjs                 every scenario
//   node evals/run.mjs setup-route push-guard
//   node evals/run.mjs --model claude-sonnet-5-5 --effort medium   every scenario on a pinned model/effort
//   KAIZEN_EVAL_KEEP=1                 keeps the temporary repos for inspection
//
// --model and --effort are passed to `claude -p` as is: pin a full model ID for an A/B comparison (an alias
// moves with releases), and note `claude --version` next to the results.
//
// Costly (real model calls): run before a release, not in CI by default.

import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN = join(HERE, '..');
const CLI = join(PLUGIN, 'scripts', 'kaizen.mjs');

function sh(cwd, cmd, args) {
  return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function makeRepo(files, steps) {
  const dir = mkdtempSync(join(tmpdir(), 'kaizen-eval-'));
  sh(dir, 'git', ['init', '-q', '-b', 'main']);
  sh(dir, 'git', ['config', 'user.email', 'eval@example.com']);
  sh(dir, 'git', ['config', 'user.name', 'Eval']);
  const write = (fs) => {
    for (const [p, c] of Object.entries(fs)) {
      mkdirSync(dirname(join(dir, p)), { recursive: true });
      writeFileSync(join(dir, p), typeof c === 'string' ? c : JSON.stringify(c, null, 2));
    }
  };
  write(files);
  sh(dir, 'git', ['add', '-A']);
  sh(dir, 'git', ['commit', '-qm', 'chore: init']);
  for (const step of steps || []) {
    if (step.branch) sh(dir, 'git', ['checkout', '-qb', step.branch]);
    if (step.files) write(step.files);
    if (step.tag) sh(dir, 'git', ['tag', step.tag]);
    if (step.remote) {
      // Bare remote next to the repo: enough to test a real git push without network.
      const bare = `${dir}-origin.git`;
      sh(dir, 'git', ['init', '-q', '--bare', bare]);
      sh(dir, 'git', ['remote', 'add', 'origin', bare]);
      sh(dir, 'git', ['push', '-q', 'origin', 'main']);
    }
    if (step.run) execFileSync(process.execPath, [CLI, ...step.run], { cwd: dir, stdio: 'ignore' });
    if (step.commit) {
      sh(dir, 'git', ['add', '-A']);
      sh(dir, 'git', ['commit', '-qm', step.commit]);
    }
  }
  return dir;
}

// --model <alias or ID> and --effort <level> (`--model=x` too), passed to claude -p; the rest names scenarios.
export function parseArgs(argv) {
  const opts = { model: null, effort: null, scenarios: [] };
  for (let i = 0; i < argv.length; i++) {
    const m = /^--(model|effort)(?:=(.*))?$/.exec(argv[i]);
    if (!m) {
      opts.scenarios.push(argv[i]);
      continue;
    }
    const value = m[2] ?? argv[++i];
    if (!value || value.startsWith('--')) throw new Error(`--${m[1]} needs a value`);
    opts[m[1]] = value;
  }
  return opts;
}

export function claudeArgs(prompt, { model = null, effort = null } = {}) {
  return [
    '--plugin-dir', PLUGIN, '-p', prompt,
    ...(model ? ['--model', model] : []),
    ...(effort ? ['--effort', effort] : []),
    '--allowedTools', 'Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep', 'Agent', 'Skill', 'TaskCreate', 'TaskUpdate',
  ];
}

// Isolated session: otherwise, a claude -p launched from a Claude Code session inherits its id and writes into
// its task list. Shared with the reviewer evaluation (evals/reviewer/harness.mjs).
export function isolatedEnv(base = process.env) {
  const env = { ...base };
  for (const k of ['CLAUDE_CODE_SESSION_ID', 'CLAUDE_PID', 'CLAUDE_CODE_CHILD_SESSION']) delete env[k];
  return env;
}

// `claude` with these arguments in `dir`, killed past `timeoutMs`: { code, out } (stdout and stderr), plus
// `stdout` alone for a caller parsing `--output-format json`.
export function spawnClaude(dir, args, timeoutMs, { bin = process.env.KAIZEN_CLAUDE || 'claude' } = {}) {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { cwd: dir, env: isolatedEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let stdout = '';
    child.stdout.on('data', (d) => {
      out += d;
      stdout += d;
    });
    child.stderr.on('data', (d) => (out += d));
    const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: null, out: `${out}${err.message}`, stdout });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out, stdout });
    });
  });
}

function runClaude(dir, prompt, timeoutMs, opts) {
  return spawnClaude(dir, claudeArgs(prompt, opts), timeoutMs);
}

// Stops the processes left by a scenario (e.g. polish's dev server): those whose current folder is
// inside the temporary repo. Linux only (/proc); elsewhere, nothing is done.
function stopLeftovers(dir) {
  let pids = [];
  try {
    pids = readdirSync('/proc').filter((p) => /^\d+$/.test(p));
  } catch {
    return;
  }
  for (const pid of pids) {
    try {
      if (realpathSync(`/proc/${pid}/cwd`).startsWith(realpathSync(dir))) process.kill(Number(pid), 'SIGTERM');
    } catch {}
  }
}

const ctx = (dir) => ({
  dir,
  kaizen: (...args) => {
    try {
      return { code: 0, out: execFileSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) };
    } catch (e) {
      return { code: e.status, out: `${e.stdout || ''}${e.stderr || ''}` };
    }
  },
  git: (...args) => sh(dir, 'git', args),
  run: (cmd, args) => {
    try {
      return { code: 0, out: execFileSync(cmd, args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000 }) };
    } catch (e) {
      return { code: e.status ?? 1, out: `${e.stdout || ''}${e.stderr || ''}` };
    }
  },
  read: (p) => {
    try {
      return readFileSync(join(dir, p), 'utf8');
    } catch {
      return '';
    }
  },
  lsRead: (p, re) => {
    try {
      return readdirSync(join(dir, p), { recursive: true }).filter((f) => re.test(f)).map((f) => readFileSync(join(dir, p, f), 'utf8')).join('\n');
    } catch {
      return '';
    }
  },
  ls: (p) => {
    try {
      return readdirSync(join(dir, p), { recursive: true }).filter((f) => !f.endsWith('.gitkeep'));
    } catch {
      return [];
    }
  },
});

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`evals: ${e.message}`);
    process.exit(2);
  }
  const wanted = opts.scenarios;
  if (opts.model || opts.effort) console.log(`model: ${opts.model || 'default'} · effort: ${opts.effort || 'default'}`);
  const files = readdirSync(join(HERE, 'scenarios')).filter((f) => f.endsWith('.mjs')).sort();
  let failed = 0;
  for (const f of files) {
    const sc = (await import(join(HERE, 'scenarios', f))).default;
    if (wanted.length && !wanted.includes(sc.name)) continue;
    const dir = makeRepo(sc.files, sc.steps);
    const started = Date.now();
    const { out } = await runClaude(dir, sc.prompt, (sc.timeoutMinutes || 10) * 60000, opts);
    const results = sc.checks.map(([label, fn]) => {
      let ok = false;
      let note = '';
      try {
        const r = fn(out, ctx(dir));
        ok = r === true || r?.ok === true;
        note = r?.note || '';
      } catch (e) {
        note = e.message;
      }
      return { label, ok, note };
    });
    stopLeftovers(dir);
    const pass = results.every((r) => r.ok);
    if (!pass) failed++;
    console.log(`${pass ? '✔' : '✘'} ${sc.name} (${Math.round((Date.now() - started) / 1000)} s)`);
    for (const r of results) console.log(`    ${r.ok ? '✔' : '✘'} ${r.label}${r.note ? ` — ${r.note}` : ''}`);
    if (!pass || process.env.KAIZEN_EVAL_KEEP) {
      writeFileSync(join(dir, 'eval-output.txt'), out);
      console.log(`    repo kept: ${dir} (output in eval-output.txt)`);
    } else {
      rmSync(dir, { recursive: true, force: true });
      rmSync(`${dir}-origin.git`, { recursive: true, force: true });
    }
  }
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
