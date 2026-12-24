// Kaizen — shared library (Node ≥ 18, zero dependencies).
// Repo root, configuration, YAML frontmatter (subset), stack detection.

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { riskOf } from './agentskills.mjs';

// ---------------------------------------------------------------------------
// Repo & configuration
// ---------------------------------------------------------------------------

// gh command to run: KAIZEN_GH may point to a Node script (the tests' fake gh); it is then
// passed to node, because Windows does not execute a .mjs directly.
export function ghCommand(args) {
  const gh = process.env.KAIZEN_GH || 'gh';
  return /\.(mjs|cjs|js)$/i.test(gh) ? [process.execPath, [gh, ...args]] : [gh, args];
}

export function repoRoot(cwd = process.cwd()) {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

export const DEFAULT_CONFIG = {
  docs_root: 'docs',
  language: 'auto',
  verify: {},
  // Quality gate (Stop hook): on as soon as a session edits code, off when the checks are green.
  gate: { enabled: true, max_blocks: 3, timeout_seconds: 600, budget_seconds: 840, max_age_hours: 24, targeted: {} },
  // cost_weights: deprecated (one weight per model family, every token type alike) — see `cost.prices`.
  review: { require_before_push: true, max_unreviewed_lines: 80, cost_weights: {} },
  // Secret scan before every commit Claude makes (secret-gate hook); ignore = path globs.
  secrets: { scan: true, ignore: [] },
  // Frozen contract (contract-gate hook): while building, the spec's success criteria, the tasks'
  // acceptance criteria and CONSTRAINTS.md are not edited without the user; frozen = extra path globs
  // frozen whole (acceptance tests, golden files).
  contract: { enabled: true, frozen: [] },
  // No weakening (weakening-gate hook): a commit or a turn that weakens verification is stopped once.
  // tests / ci = extra path globs read as test files / CI files; ignore = path globs never analysed.
  weakening: { enabled: true, tests: [], ci: [], ignore: [] },
  pr: { max_lines: 400, ignore: ['*.lock', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', '*.min.*', '*.snap', '*.generated.*', 'dist/**', 'vendor/**'] },
  // Prices per million tokens, per model family and token type, for `kaizen cost` and metrics: overrides of
  // ledger.mjs PRICES (Anthropic API list prices, $), family by family, type by type.
  cost: { prices: {} },
  // Model per phase: the session `status` recommends opening for the next command, the warning when
  // /kaizen:build starts on another model than `build`, and the quality gate's escalation (`escalate_to`,
  // `escalate_effort`) after `escalate_after` blocks. Advice only — the session model stays the user's
  // choice. Off until measured on your features (docs/concepts/the-loop.md, Models per phase). Effort: high
  // only where a miss costs the most later (plan, security), low where the work is mechanical.
  // `build_fork`: /kaizen:build-fork (one task, forked on a Sonnet agent) allowed — off by default.
  models: {
    enabled: false,
    design: 'opus',
    build: 'sonnet',
    review: 'opus',
    effort: { design: 'medium', plan: 'high', build: 'medium', watch: 'low', learn: 'low', metrics: 'low', review: 'medium', security: 'high' },
    escalate_after: 2,
    escalate_to: 'opus',
    escalate_effort: 'high',
    build_fork: false,
  },
  // Where the shared and per-branch state lives (lib.mjs stateDirs): null = under git's common directory.
  // A folder of your own: absolute, ~/…, or relative to the main clone. KAIZEN_STATE_DIR (environment) does
  // the same machine-wide, one sub-folder per repository. Changing it is a loosening (contract gate).
  state: { dir: null },
  // Risk tiers (1.6.0): the spec's `Risk:` line decides (agentskills.mjs riskOf); `default` when it has none.
  // exploration: no review required for a push while the branch's unreviewed lines stay within
  // review.max_unreviewed_lines × exploration_factor. critical: a review covering HEAD exactly, the person
  // confirms every push, and evidence needs every criterion's verify passing. `hints`: case-insensitive
  // regular expressions on repository-relative paths — a warning when a non-critical branch touches one,
  // never a reclassification. Lowering `default`, raising the factor or removing a hint is a loosening.
  risk: {
    default: 'routine',
    exploration_factor: 5,
    hints: [
      '(^|/)(auth|authn|authz|authentication|authorization|oauth|oidc|saml|sso|login|signin|signup)([/._-]|$)',
      'passw(or)?d|credential|secret|api[_-]?keys?([/._-]|$)|private[_-]?key',
      'crypto|encrypt|decrypt|(^|/)(jwt|keys?|certs?|tls)([/._-]|$)',
      'payment|billing|checkout|invoice|refund|stripe|(^|/)(pay|wallet|card)s?([/._-]|$)',
      '(^|/)(pii|gdpr|kyc|personal[_-]?data|consent)([/._-]|$)',
    ],
  },
};

// ---------------------------------------------------------------------------
// State — three scopes, so a disposable worktree never takes the measure with it (1.5.0):
//   shared    <git-common-dir>/kaizen/state/            every checkout of the repository
//   branch    <shared>/branches/<branchKey>/              one folder per branch (git checks a branch out once)
//   worktree  <git-dir>/kaizen/state/                     this checkout's sessions; git removes it with the worktree
// `state.dir` (configuration: as is, absolute, ~/ or relative to the main clone) or KAIZEN_STATE_DIR
// (environment: one sub-folder per repository) moves the shared and branch scopes. Each file's scope comes
// from its name: callers only name the file. Kaizen ≤ 1.4's <worktree>/.kaizen/state/ is migrated on first use.
// ---------------------------------------------------------------------------

export const STATE_SCOPES = {
  'friction.jsonl': 'shared',
  'ledger.jsonl': 'shared',
  'hooks-seen.json': 'shared',
  pr: 'shared',
  'reviews.json': 'branch',
  'push-offers.json': 'branch',
  'quality.json': 'branch',
  // 1.6.0: the last run of `kaizen criteria --run`, the doubt and security practices seen run.
  'criteria.json': 'branch',
  'practices.json': 'branch',
  // 1.7.0: the learning loop — the decisions on candidates, the inbox a factory drops defect reports into —
  // and the reviewer evaluation's runs.
  'learn-candidates.json': 'shared',
  inbox: 'shared',
  evals: 'shared',
};
const scopeOf = (name) => STATE_SCOPES[String(name).split(/[\\/]/)[0]] || 'worktree';

// A folder name for a branch: safe on every file system (Windows forbids <>:"|?*), and never shared by two
// branches that differ only by case or by a replaced character (the hash is of the exact name).
export function branchKey(branch) {
  const slug = String(branch).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 60) || 'branch';
  return `${slug}-${createHash('sha1').update(String(branch)).digest('hex').slice(0, 10)}`;
}

// Git's folders of a checkout, read once per process (the hooks run on every tool call).
const gitDirsCache = new Map();
function gitDirs(root) {
  if (!gitDirsCache.has(root)) {
    let out = null;
    try {
      out = execFileSync('git', ['rev-parse', '--git-dir', '--git-common-dir'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split(/\r?\n/);
    } catch {}
    // Outside git (never for Kaizen's callers, which take the root from git): null, the old layout.
    gitDirsCache.set(root, out?.length === 2 ? { gitDir: resolve(root, out[0]), commonDir: resolve(root, out[1]) } : null);
  }
  return gitDirsCache.get(root);
}

// The checked-out branch, read from HEAD (no git process); null when detached. A reftable repository keeps
// a stub HEAD (`refs/heads/.invalid`): git is asked then.
export function headBranch(root) {
  const g = gitDirs(root);
  if (!g) return null;
  try {
    const name = /^ref: refs\/heads\/(.+?)\s*$/.exec(readFileSync(join(g.gitDir, 'HEAD'), 'utf8'))?.[1] || null;
    if (name !== '.invalid') return name;
    // The full name, not `--short` (`heads/x` when a tag is named x too).
    return /^refs\/heads\/(.+)$/.exec(execFileSync('git', ['symbolic-ref', '--quiet', 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim())?.[1] || null;
  } catch {
    return null;
  }
}

// The folder a clone's relative paths start from: the main clone for `<clone>/.git`, the git folder itself
// for a bare clone or a submodule — never a worktree, which goes away.
const cloneHome = (commonDir) => (basename(commonDir) === '.git' ? dirname(commonDir) : commonDir);

// The repository's name for KAIZEN_STATE_DIR: its origin URL (stable across fresh clones), else the main
// clone's folder name with a hash of its place (two repositories named alike never share a folder).
function repoSlug(commonDir) {
  let url = null;
  try {
    const cfg = readFileSync(join(commonDir, 'config'), 'utf8');
    url = /\[remote "origin"\][^[]*?\n\s*url\s*=\s*(.+)/.exec(cfg)?.[1]?.trim() || null;
  } catch {}
  const name = url
    ? url.replace(/^[a-z+]+:\/\//i, '').replace(/^[^@/]+@/, '').replace(/\.git$/i, '').replace(/:/g, '/')
    : `${basename(cloneHome(commonDir))}-${createHash('sha1').update(resolve(commonDir)).digest('hex').slice(0, 8)}`;
  return name.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '') || 'repo';
}

function configuredStateDir(root, commonDir) {
  let dir = null;
  try {
    dir = loadConfig(root).state?.dir || null;
  } catch {}
  if (typeof dir === 'string' && dir.trim()) {
    const d = dir.trim();
    if (/^~([\\/]|$)/.test(d)) return join(homedir(), d.slice(1));
    if (isAbsolute(d)) return d;
    // Relative: to the main clone (a bare clone's git folder), which outlives the worktrees.
    return resolve(cloneHome(commonDir), d);
  }
  const env = process.env.KAIZEN_STATE_DIR;
  if (env && env.trim()) return join(resolve(env.trim()), repoSlug(commonDir));
  return null;
}

// The three folders of a checkout: { shared, branch, worktree, branchName, legacy }. Creates nothing,
// except when it migrates Kaizen ≤ 1.4 state it finds (once per process and checkout).
export function stateDirs(root) {
  const legacy = join(root, '.kaizen', 'state');
  const g = gitDirs(root);
  if (!g) return { shared: legacy, branch: legacy, worktree: legacy, branchName: null, legacy };
  const { gitDir, commonDir } = g;
  const shared = configuredStateDir(root, commonDir) || join(commonDir, 'kaizen', 'state');
  const worktree = join(gitDir, 'kaizen', 'state');
  const branchName = headBranch(root);
  const dirs = { shared, branch: branchName ? join(shared, 'branches', branchKey(branchName)) : worktree, worktree, branchName, legacy };
  migrateLegacy(root, dirs);
  return dirs;
}

// Absolute path of a state file (or of the `pr/` folder), from its scope.
export function stateFile(root, name) {
  const d = stateDirs(root);
  return join(d[scopeOf(name)], name);
}

// The folder of a scope, created on demand (a .gitignore of its own, should state.dir sit in a working tree).
export function stateDir(root, scope = 'worktree') {
  const dir = stateDirs(root)[scope];
  ensureDir(dir);
  return dir;
}

function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
  if (!existsSync(join(dir, '.gitignore'))) {
    try {
      writeFileSync(join(dir, '.gitignore'), '*\n');
    } catch {}
  }
}

// JSON state. Reading never creates a folder: hooks read it on every command.
export function readState(root, name, fallback) {
  try {
    return JSON.parse(readFileSync(stateFile(root, name), 'utf8'));
  } catch {
    return fallback;
  }
}

// Atomic: a temporary file renamed over the target, so a reader never sees half a file. Windows may refuse
// the rename while another process reads the target (EPERM): then a plain write.
function writeAtomic(file, text) {
  ensureDir(dirname(file));
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    writeFileSync(tmp, text);
    renameSync(tmp, file);
  } catch {
    rmSync(tmp, { force: true });
    writeFileSync(file, text);
  }
}

export function writeState(root, name, value) {
  writeAtomic(stateFile(root, name), `${JSON.stringify(value, null, 2)}\n`);
}

// One line appended to a JSONL state file (friction, ledger).
export function appendState(root, name, line) {
  const file = stateFile(root, name);
  ensureDir(dirname(file));
  appendFileSync(file, line.endsWith('\n') ? line : `${line}\n`);
}

// --- Migration of Kaizen ≤ 1.4's <worktree>/.kaizen/state/ ----------------------------------------------
// Each old entry is claimed by a rename to a unique name — the four Stop hooks run at once, and only one
// rename succeeds — then moved to its scope: JSONL appended, branch maps split per branch (the newer `at`
// wins), the rest kept where a newer Kaizen already wrote it. The emptied folder is removed.
// A claim's age is the time written in its name (`<name>.migrating-<ms>-<pid>-<rand>`), never the file's
// mtime: a rename keeps the mtime, and old state is older than any delay — another hook would take a live
// claim over and append the same log twice.
const migrated = new Set();
const CLAIM = '.migrating-';
const CLAIM_STALE_MS = 60 * 1000;
const claimAge = (entry) => Date.now() - Number(/\.migrating-(\d+)-/.exec(entry)?.[1] || 0);

function moveEntry(src, dst) {
  ensureDir(dirname(dst));
  try {
    renameSync(src, dst);
  } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    cpSync(src, dst, { recursive: true });
    rmSync(src, { recursive: true, force: true });
  }
}

const newer = (a, b) => String(a?.at || '') >= String(b?.at || '');

function migrateLegacy(root, dirs) {
  const key = `${root}\0${dirs.shared}`;
  if (migrated.has(key)) return;
  migrated.add(key);
  const old = dirs.legacy;
  // Same folder (state.dir pointed at the old place): nothing to move.
  if (!existsSync(old) || resolve(old) === resolve(dirs.shared) || resolve(old) === resolve(dirs.worktree)) return;
  let entries;
  try {
    entries = readdirSync(old);
  } catch {
    return;
  }
  // A file someone committed (`git add -f`) is theirs: moving it would delete a tracked file.
  let tracked = new Set();
  try {
    const out = execFileSync('git', ['ls-files', '-z', '--', '.kaizen/state'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    tracked = new Set(out.split('\0').filter(Boolean).map((p) => p.slice('.kaizen/state/'.length).split('/')[0]));
  } catch {}
  for (const entry of entries) {
    if (entry === '.gitignore' || tracked.has(entry)) continue;
    let name = entry;
    if (entry.includes(CLAIM)) {
      // A claim left by a hook that died mid-way: taken over after a minute.
      if (claimAge(entry) < CLAIM_STALE_MS) continue;
      name = entry.slice(0, entry.indexOf(CLAIM));
    }
    const claimed = join(old, `${name}${CLAIM}${Date.now()}-${process.pid}-${randomBytes(4).toString('hex')}`);
    try {
      renameSync(join(old, entry), claimed);
    } catch {
      continue; // another hook claimed it first
    }
    try {
      migrateOne(dirs, name, claimed);
    } catch (err) {
      // Never lose state: put it back for the next attempt.
      try {
        renameSync(claimed, join(old, name));
      } catch {}
      process.stderr.write(`[kaizen] state migration: ${name}: ${err.message}\n`);
    }
  }
  try {
    if (readdirSync(old).every((e) => e === '.gitignore')) rmSync(old, { recursive: true, force: true });
  } catch {}
}

function migrateOne(dirs, name, src) {
  const scope = scopeOf(name);
  const target = join(dirs[scope], name);
  if (name.endsWith('.jsonl')) {
    ensureDir(dirname(target));
    const text = readFileSync(src, 'utf8');
    if (text.trim()) appendFileSync(target, text.endsWith('\n') ? text : `${text}\n`);
    // Appended: from here on, never put back (it would be appended again). A file that cannot be removed
    // (Windows: open elsewhere) is emptied, so a later take-over appends nothing.
    try {
      rmSync(src, { force: true });
    } catch {
      try {
        writeFileSync(src, '');
      } catch {}
    }
    return;
  }
  if (name === 'reviews.json' || name === 'push-offers.json') {
    let map = {};
    try {
      map = JSON.parse(readFileSync(src, 'utf8')) || {};
    } catch {}
    for (const [branch, entry] of Object.entries(map)) {
      const file = join(dirs.shared, 'branches', branchKey(branch), name);
      let current = {};
      try {
        current = JSON.parse(readFileSync(file, 'utf8')) || {};
      } catch {}
      if (!current[branch] || newer(entry, current[branch])) writeAtomic(file, `${JSON.stringify({ ...current, [branch]: entry }, null, 2)}\n`);
    }
    rmSync(src, { force: true });
    return;
  }
  if (name === 'pr') {
    for (const f of readdirSync(src)) if (!existsSync(join(target, f))) moveEntry(join(src, f), join(target, f));
    rmSync(src, { recursive: true, force: true });
    return;
  }
  if (name === 'hooks-seen.json' && existsSync(target)) {
    let a = null;
    let b = null;
    try {
      a = JSON.parse(readFileSync(src, 'utf8'));
      b = JSON.parse(readFileSync(target, 'utf8'));
    } catch {}
    if (a && newer(a, b)) writeAtomic(target, `${JSON.stringify(a, null, 2)}\n`);
    rmSync(src, { force: true });
    return;
  }
  // Anything else: kept where a newer Kaizen already wrote it, moved otherwise.
  if (existsSync(target)) rmSync(src, { recursive: true, force: true });
  else moveEntry(src, target);
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new Error(`${file}: invalid JSON (${err.message})`);
  }
}

// config.local.json (not versioned) wins over config.json, key by key.
// docs_root is only read from config.json: where deliverables live is a team decision.
export function loadConfig(root) {
  const base = root ? readJson(join(root, '.kaizen', 'config.json')) || {} : {};
  const local = root ? readJson(join(root, '.kaizen', 'config.local.json')) || {} : {};
  return mergeConfig(base, local);
}

// The configuration config.json and config.local.json make together (contract-gate compares it before
// and after an edit of either).
export function mergeConfig(base = {}, local = {}) {
  const { docs_root: _ignored, ...localRest } = local;
  const merged = { ...DEFAULT_CONFIG, ...base, ...localRest };
  merged.gate = { ...DEFAULT_CONFIG.gate, ...(base.gate || {}), ...(local.gate || {}) };
  merged.verify = { ...(base.verify || {}), ...(local.verify || {}) };
  merged.pr = { ...DEFAULT_CONFIG.pr, ...(base.pr || {}), ...(local.pr || {}) };
  merged.review = { ...DEFAULT_CONFIG.review, ...(base.review || {}), ...(local.review || {}) };
  merged.secrets = { ...DEFAULT_CONFIG.secrets, ...(base.secrets || {}), ...(local.secrets || {}) };
  merged.contract = { ...DEFAULT_CONFIG.contract, ...(base.contract || {}), ...(local.contract || {}) };
  merged.weakening = { ...DEFAULT_CONFIG.weakening, ...(base.weakening || {}), ...(local.weakening || {}) };
  merged.cost = { ...DEFAULT_CONFIG.cost, ...(base.cost || {}), ...(local.cost || {}) };
  merged.models = { ...DEFAULT_CONFIG.models, ...(base.models || {}), ...(local.models || {}) };
  merged.models.effort = { ...DEFAULT_CONFIG.models.effort, ...(base.models?.effort || {}), ...(local.models?.effort || {}) };
  merged.state = { ...DEFAULT_CONFIG.state, ...(base.state || {}), ...(local.state || {}) };
  merged.risk = { ...DEFAULT_CONFIG.risk, ...(base.risk || {}), ...(local.risk || {}) };
  if (base.docs_root) merged.docs_root = base.docs_root;
  return merged;
}

// The phase a /kaizen: command belongs to, for `models`: design decides, build executes, review controls.
// debug starts on the build model: the quality gate escalates to `escalate_to` when it stays stuck.
// webperf and a11y only hand the audit to their persona, which carries its own model (aliases.mjs).
export const PHASES = {
  design: ['ideate', 'spec', 'plan', 'adr', 'doubt', 'migrate', 'constraints'],
  build: ['build', 'build-fork', 'test', 'code-simplify', 'webperf', 'a11y', 'debug', 'watch', 'learn', 'metrics'],
  review: ['review', 'security', 'ship'],
};

// The session to open for a /kaizen: command when `models.enabled`: `claude --model <m> [--effort <e>]`
// (effort per command first, then per phase). Null when off, or for a command outside the cycle.
export function launchFor(command, config) {
  const models = config?.models;
  if (!models?.enabled) return null;
  // Digits included: agent-skills names a command `a11y`.
  const name = /\/kaizen:([a-z][a-z0-9-]*)/.exec(String(command || ''))?.[1];
  const phase = Object.keys(PHASES).find((p) => PHASES[p].includes(name));
  const model = phase && models[phase];
  if (!model) return null;
  const effort = models.effort?.[name] || models.effort?.[phase] || null;
  return { phase, model, effort, command: `claude --model ${model}${effort ? ` --effort ${effort}` : ''}` };
}

// A file a tool names (absolute, or relative to the session's cwd), relative to the repository, POSIX
// slashes. Both sides are resolved to their real path first: git reports the real one, while the tool may
// pass a symbolic link (macOS: /var → /private/var) or a Windows short name (RUNNER~1). A file not
// written yet resolves through its nearest existing folder — found by halving, since every prefix of an
// existing path exists: a few calls and no recursion, even for a path thousands of folders deep (a
// recursive walk overflowed the stack there, and the gate let the command through).
export function realPath(p) {
  const real = (q) => {
    try {
      return realpathSync.native(q);
    } catch {
      return null;
    }
  };
  const whole = real(p);
  if (whole !== null) return whole;
  const top = parse(p).root;
  const parts = p.slice(top.length).split(/[\\/]+/).filter(Boolean);
  const prefix = (n) => top + parts.slice(0, n).join(sep);
  let lo = 0; // prefix(lo) exists (the root is taken as existing), prefix(hi + 1) does not
  let hi = parts.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (real(prefix(mid)) !== null) lo = mid;
    else hi = mid - 1;
  }
  const base = lo === 0 ? real(top) ?? top : real(prefix(lo));
  return join(base, parts.slice(lo).join(sep));
}
// An absolute path as a repository-relative POSIX path, or null outside it (or the root itself). Both
// sides go through their real path first: git gives the root real (macOS /private/var, Windows long
// names with `/`), while Claude's folder may be a symlink (/var) or an 8.3 short name (RUNNER~1); the
// platform's `relative` then deals with separators, case (Windows) and drives. `path` and `real` are
// injectable to test other platforms.
export function pathInRepo(root, abs, { path = { relative, isAbsolute, sep }, real = realPath } = {}) {
  const rel = path.relative(real(root), real(abs));
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || rel.startsWith('../') || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join('/');
}

// A commit plan (secrets.mjs commitPlan with a cwd: absolute paths) made repository-relative, so git
// reads its paths from the root whatever folder the command ran in; paths outside the repository go.
export function planInRepo(root, plan, opts) {
  const map = (list) => list.map((p) => pathInRepo(root, p, opts)).filter(Boolean);
  const out = { ...plan, paths: map(plan.paths || []) };
  if (plan.commitPaths) {
    out.commitPaths = map(plan.commitPaths);
    if (!out.commitPaths.length) out.only = false;
  }
  return out;
}

export function repoRelative(root, file, cwd = root) {
  const abs = isAbsolute(file) ? file : join(cwd, file);
  return relative(realPath(root), realPath(abs)).split(sep).join('/');
}

export function docsRoot(root, config = loadConfig(root)) {
  const value = config.docs_root || 'docs';
  if (isAbsolute(value)) throw new Error(`docs_root must be relative to the repo: "${value}"`);
  const abs = resolve(root, value);
  const rel = relative(root, abs);
  if (!rel || rel.startsWith('..') || rel.split(sep)[0] === '.git') {
    throw new Error(`invalid docs_root: "${value}" (must stay inside the repo, not the root itself and not .git)`);
  }
  return abs;
}

// ---------------------------------------------------------------------------
// YAML frontmatter — a subset sufficient for learnings and skills:
// scalars, quoted strings, inline lists [a, b] and dash lists.
// ---------------------------------------------------------------------------

function unquote(v) {
  const s = v.trim();
  if (s.length >= 2 && ((s[0] === '"' && s.at(-1) === '"') || (s[0] === "'" && s.at(-1) === "'"))) {
    return s.slice(1, -1).replace(/\\"/g, '"');
  }
  return s;
}

function splitInline(list) {
  const out = [];
  let cur = '';
  let quote = null;
  for (const ch of list) {
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out.map(unquote).filter((x) => x !== '');
}

function scalar(v) {
  let s = v.trim();
  // Trailing YAML comment ("#" preceded by whitespace), outside quoted strings.
  if (!/^["']/.test(s)) s = s.replace(/\s+#.*$/, '');
  if (s === '') return '';
  if (s.startsWith('[') && s.endsWith(']')) return splitInline(s.slice(1, -1));
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s === 'null' || s === '~') return null;
  return unquote(s);
}

export function parseFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!m) return { data: null, body: text, error: 'missing frontmatter' };
  const data = {};
  let key = null;
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const item = /^\s+-\s?(.*)$/.exec(line);
    if (item && key) {
      if (!Array.isArray(data[key])) data[key] = [];
      data[key].push(unquote(item[1]));
      continue;
    }
    const kv = /^([A-Za-z_][\w-]*)\s*:(.*)$/.exec(line);
    if (kv) {
      key = kv[1];
      const raw = kv[2];
      if (raw.trim() === '|' || raw.trim() === '>') {
        const block = [];
        while (i + 1 < lines.length && (/^\s+/.test(lines[i + 1]) || !lines[i + 1].trim())) {
          block.push(lines[++i].trim());
        }
        data[key] = block.join(raw.trim() === '|' ? '\n' : ' ').trim();
      } else {
        data[key] = raw.trim() === '' ? [] : scalar(raw);
      }
      continue;
    }
    return { data, body: text.slice(m[0].length), error: `unreadable line: "${line.trim()}"` };
  }
  return { data, body: text.slice(m[0].length), error: null };
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

export function walkMarkdown(dir, { skipDirs = ['_archived', 'node_modules', '.git'] } = {}) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!skipDirs.includes(entry.name)) out.push(...walkMarkdown(full, { skipDirs }));
    } else if (entry.isFile() && entry.name.endsWith('.md') && entry.name.toLowerCase() !== 'readme.md') {
      out.push(full);
    }
  }
  return out.sort();
}

export function isFile(p) {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Stack detection → verification commands (test, lint, typecheck)
// ---------------------------------------------------------------------------

function onPath(bin) {
  const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [bin], { stdio: 'ignore' });
  return r.status === 0;
}

function nodeRunner(root) {
  if (existsSync(join(root, 'pnpm-lock.yaml'))) return 'pnpm';
  if (existsSync(join(root, 'yarn.lock'))) return 'yarn';
  if (existsSync(join(root, 'bun.lockb')) || existsSync(join(root, 'bun.lock'))) return 'bun';
  return 'npm';
}

function runScript(pm, name) {
  return pm === 'npm' ? `npm run -s ${name}` : `${pm} run ${name}`;
}

export function detectStack(root) {
  const stacks = [];
  const verify = {};
  const set = (k, v) => {
    if (v && !verify[k]) verify[k] = v;
  };

  const pkgFile = join(root, 'package.json');
  if (existsSync(pkgFile)) {
    let scripts = {};
    try {
      scripts = JSON.parse(readFileSync(pkgFile, 'utf8')).scripts || {};
    } catch {}
    const pm = nodeRunner(root);
    stacks.push(`node (${pm})`);
    const placeholder = /no test specified/.test(scripts.test || '');
    if (scripts.test && !placeholder) set('test', pm === 'npm' ? 'npm test --silent' : `${pm} test`);
    for (const n of ['lint', 'eslint']) if (scripts[n]) set('lint', runScript(pm, n));
    for (const n of ['typecheck', 'type-check', 'tsc', 'check-types']) if (scripts[n]) set('typecheck', runScript(pm, n));
    if (!verify.typecheck && existsSync(join(root, 'tsconfig.json'))) set('typecheck', 'npx --no-install tsc --noEmit');
    set('audit', pm === 'npm' ? 'npm audit --audit-level=high' : pm === 'pnpm' ? 'pnpm audit --audit-level high' : pm === 'yarn' ? 'yarn npm audit --severity high' : null);
  }

  if (existsSync(join(root, 'pyproject.toml')) || existsSync(join(root, 'setup.py')) || existsSync(join(root, 'requirements.txt'))) {
    stacks.push('python');
    const py = existsSync(join(root, 'uv.lock')) ? 'uv run ' : existsSync(join(root, 'poetry.lock')) ? 'poetry run ' : '';
    if (existsSync(join(root, 'tests')) || existsSync(join(root, 'pytest.ini')) || existsSync(join(root, 'conftest.py'))) set('test', `${py}pytest -q`);
    let pyproject = '';
    try {
      pyproject = readFileSync(join(root, 'pyproject.toml'), 'utf8');
    } catch {}
    if (/\[tool\.ruff/.test(pyproject) || existsSync(join(root, 'ruff.toml'))) set('lint', `${py}ruff check .`);
    if (/\[tool\.mypy/.test(pyproject) || existsSync(join(root, 'mypy.ini'))) set('typecheck', `${py}mypy .`);
    if (onPath('pip-audit')) set('audit', 'pip-audit');
  }

  if (existsSync(join(root, 'go.mod'))) {
    stacks.push('go');
    set('test', 'go test ./...');
    set('lint', 'go vet ./...');
    if (onPath('govulncheck')) set('audit', 'govulncheck ./...');
  }

  if (existsSync(join(root, 'Cargo.toml'))) {
    stacks.push('rust');
    set('test', 'cargo test --quiet');
    set('lint', 'cargo clippy --quiet -- -D warnings');
    if (onPath('cargo-audit')) set('audit', 'cargo audit');
  }

  if (existsSync(join(root, 'pom.xml'))) {
    stacks.push('java (maven)');
    set('test', `${existsSync(join(root, 'mvnw')) ? './mvnw' : 'mvn'} -q test`);
  }

  if (existsSync(join(root, 'build.gradle')) || existsSync(join(root, 'build.gradle.kts'))) {
    stacks.push('jvm (gradle)');
    set('test', `${existsSync(join(root, 'gradlew')) ? './gradlew' : 'gradle'} test -q`);
  }

  if (existsSync(join(root, 'Gemfile'))) {
    stacks.push('ruby');
    if (existsSync(join(root, 'spec'))) set('test', 'bundle exec rspec');
    else if (existsSync(join(root, 'test'))) set('test', 'bundle exec rake test');
    if (existsSync(join(root, '.rubocop.yml'))) set('lint', 'bundle exec rubocop');
    if (onPath('bundle-audit')) set('audit', 'bundle-audit check --update');
  }

  if (existsSync(join(root, 'composer.json'))) {
    stacks.push('php');
    if (existsSync(join(root, 'vendor', 'bin', 'phpunit'))) set('test', 'vendor/bin/phpunit');
  }

  if (!verify.test && existsSync(join(root, 'Makefile'))) {
    try {
      if (/^test\s*:/m.test(readFileSync(join(root, 'Makefile'), 'utf8'))) set('test', 'make test');
    } catch {}
  }

  return { stacks, verify };
}

// Effective commands: the repo config wins, detection fills the gaps.
export function verifyCommands(root, config = loadConfig(root)) {
  const detected = detectStack(root);
  const cmds = { ...detected.verify, ...config.verify };
  for (const k of Object.keys(cmds)) if (!cmds[k]) delete cmds[k];
  return { stacks: detected.stacks, commands: cmds, configured: Object.keys(config.verify || {}) };
}

// ---------------------------------------------------------------------------
// Running the checks (shared by the CLI and the Stop hook)
// ---------------------------------------------------------------------------

function tail(text, n = 40) {
  const lines = text.replace(/\s+$/, '').split(/\r?\n/);
  return lines.slice(-n).join('\n');
}

// Replaces {files} with the file list, each one quoted for the shell.
export function withFiles(command, files) {
  const quoted = files.map((f) => (process.platform === 'win32' ? `"${f.replace(/"/g, '\\"')}"` : `'${f.replace(/'/g, "'\\''")}'`)).join(' ');
  return command.replaceAll('{files}', quoted);
}

// Runs a shell command synchronously with a timeout, and kills its whole process tree when the
// timeout is exceeded (run-bounded.mjs): an interrupted check never survives in the background.
// → { status, timedOut, stdout, stderr }
const BOUNDED = fileURLToPath(new URL('./run-bounded.mjs', import.meta.url));

export function runBounded(command, { cwd, env, timeoutMs }) {
  const r = spawnSync(process.execPath, [BOUNDED, String(Math.max(1, Math.round(timeoutMs))), command], {
    cwd,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    // Safety net in case the launcher itself never returns.
    timeout: timeoutMs + 15000,
    killSignal: 'SIGKILL',
  });
  let meta = {};
  try {
    meta = JSON.parse(r.output?.[3] || '{}');
  } catch {}
  const timedOut = Boolean(meta.timedOut) || r.error?.code === 'ETIMEDOUT';
  return { status: timedOut ? null : (meta.code ?? r.status), timedOut, stdout: r.stdout || '', stderr: r.stderr || '' };
}

export function runVerify(root, { only, timeoutSeconds, budgetSeconds, overrides = {} } = {}) {
  const config = loadConfig(root);
  const { commands: detected } = verifyCommands(root, config);
  const commands = { ...detected, ...overrides };
  // The dependency audit (network, slow) only runs when explicitly requested (--only audit).
  const wanted = only ? only.split(',').map((s) => s.trim()) : Object.keys(commands).filter((k) => k !== 'audit');
  const perCommand = (timeoutSeconds || config.gate.timeout_seconds || 600) * 1000;
  // Global budget (Stop hook): a command only starts if time remains, and never exceeds what is
  // left — otherwise the hook would be killed by its own timeout and protect nothing.
  const deadline = budgetSeconds ? Date.now() + budgetSeconds * 1000 : Infinity;
  const results = [];
  for (const name of wanted) {
    const cmd = commands[name];
    if (!cmd) continue;
    const remaining = deadline - Date.now();
    if (remaining < 1000) {
      results.push({ name, command: cmd, ok: true, skipped: true, exit: 'budget', seconds: 0, output: '' });
      continue;
    }
    const started = Date.now();
    const r = runBounded(cmd, { cwd: root, timeoutMs: Math.min(perCommand, remaining) });
    results.push({
      name,
      command: cmd,
      ok: r.status === 0 && !r.timedOut,
      exit: r.timedOut ? 'timeout' : r.status,
      seconds: Math.round((Date.now() - started) / 100) / 10,
      output: tail(`${r.stdout}${r.stderr}`),
    });
  }
  return results;
}


// ---------------------------------------------------------------------------
// Git: default branch, comparison base, diff size
// ---------------------------------------------------------------------------

export function git(root, args, { allowFail = false, env = null } = {}) {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024, ...(env ? { env: { ...process.env, ...env } } : {}) }).trim();
  } catch (err) {
    if (allowFail) return null;
    throw new Error(`git ${args.join(' ')} : ${String(err.stderr || err.message).trim().split('\n')[0]}`);
  }
}

export function defaultBranch(root) {
  const head = git(root, ['rev-parse', '--abbrev-ref', 'origin/HEAD'], { allowFail: true });
  if (head && head.startsWith('origin/')) return head.slice('origin/'.length);
  for (const b of ['main', 'master', 'trunk', 'develop']) {
    if (git(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${b}`], { allowFail: true })) return b;
    if (git(root, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${b}`], { allowFail: true })) return b;
  }
  return null;
}

export function diffBase(root, explicit) {
  if (explicit) return explicit;
  const def = defaultBranch(root);
  if (!def) return null;
  for (const ref of [`origin/${def}`, def]) {
    const mb = git(root, ['merge-base', 'HEAD', ref], { allowFail: true });
    if (mb) return mb;
  }
  return null;
}

// Friction log: each time a guard rail stops the work, and what lifts it (review recorded, push confirmed by the user).
// `metrics` → friction reads it. Never throws: logging must never change what a gate decides.
// Shared state (stateFile): the log outlives the worktree it was written in. Each event carries the branch
// it was logged on (1.5.0; `kaizen evidence` counts a branch's events).
export const FRICTION = 'friction.jsonl';

export function logFriction(root, event) {
  try {
    // The secret gate runs in every repo: only a Kaizen repo keeps a log.
    if (!existsSync(join(root, '.kaizen', 'config.json'))) return;
    const branch = event.branch ?? headBranch(root);
    // The tier in effect (1.6.0), for `metrics` per tier: a failure to read it never stops the logging.
    let risk = event.risk ?? null;
    if (!risk) {
      try {
        risk = riskOf(root, loadConfig(root)).tier;
      } catch {}
    }
    appendState(root, FRICTION, JSON.stringify({ at: new Date().toISOString(), ...event, ...(branch ? { branch } : {}), ...(risk ? { risk } : {}) }));
  } catch {}
}

// A Bash gate that could not read the command within its budget (shell.mjs UnreadableCommand) blocks it:
// fail closed. Before, a hook killed by its timeout let the command through unchecked. `root` may be null
// (outside a repository): nothing is logged then. Other internal errors still let the command through.
export function isUnreadable(err) {
  return err?.code === 'KAIZEN_UNREADABLE';
}
export function refuseUnreadable(root, gate, err) {
  if (root) logFriction(root, { gate, kind: 'unreadable', source: 'claude' });
  const ms = err?.budget || 0;
  const within = ms >= 1000 ? `${Math.round(ms / 100) / 10} s` : `${ms} ms`;
  process.stderr.write(
    `[kaizen] ${gate} gate: the command could not be read within ${within}, so it is blocked rather than let through unchecked.\n` +
      'Nothing is wrong with the change itself: run it as simpler commands — one `git commit` or `git push` per call, a long\n' +
      'message in a file given with `-F`, no deeply nested quotes or here-documents. If it must run as written, ask the user\n' +
      'to run it in their terminal.\n',
  );
  process.exit(2);
}

// The two-step override of the gates that guard what the agent grades itself on (contract, weakening),
// the review gate's: the first attempt of a change is stopped so Claude asks the user; the same change
// retried within 30 minutes reaches Claude Code's permission prompt, which only the user answers. Single
// use: a third attempt is stopped again. `key` names the change (gate, file, hash of the result).
const OFFER_TTL_MS = 30 * 60 * 1000;
export function gateOffer(root, key, { now = Date.now() } = {}) {
  const offers = readState(root, 'gate-offers.json', {});
  for (const [k, at] of Object.entries(offers)) if (!(now - Date.parse(at) < OFFER_TTL_MS)) delete offers[k];
  const pending = key in offers;
  if (pending) delete offers[key];
  else offers[key] = new Date(now).toISOString();
  writeState(root, 'gate-offers.json', offers);
  return pending;
}

// A PreToolUse hook hands the decision to the user: Claude Code's own permission prompt ("ask"). In
// bypass-permissions mode nothing guarantees that prompt is shown: refused instead (exit 2), with the
// safe way out. Exits the process.
export function askUser(input, reason, safe, context = null) {
  if (input.permission_mode === 'bypassPermissions') {
    process.stderr.write(`${reason}\n[kaizen] Claude Code is in bypass-permissions mode: the user cannot be asked. ${safe}\n`);
    process.exit(2);
  }
  const out = { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: reason };
  if (context) out.additionalContext = context;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: out }));
  process.exit(0);
}

// Why a push was refused, as a stable key for metrics (checkPush's reason is a sentence).
export function pushReasonKey(res) {
  if (!res.review) return 'no_review';
  if (res.review.verdict === 'unread') return 'unread_review';
  if (res.unreviewed_lines > 0 && /lines changed since the review/.test(res.reason)) return 'stale';
  if (/⛔/.test(res.reason)) return 'blocked_verdict';
  return 'other';
}

export function globToRegex(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      re += '.*';
      i++;
      if (glob[i + 1] === '/') i++;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`(^|/)${re}$`);
}

// Git tree of the current state (committed + uncommitted, .gitignore honored), without touching the
// user's index: this is what a review actually read. Comparing this tree to HEAD at push time tells
// exactly what changed since the review.
export function worktreeTree(root) {
  const dir = mkdtempSync(join(tmpdir(), 'kaizen-index-'));
  const env = { ...process.env, GIT_INDEX_FILE: join(dir, 'index') };
  try {
    const run = (args) => execFileSync('git', args, { cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    // Starting from a copy of the real index reuses its stat cache: only modified files are
    // rehashed, even in a large repo. Without an index (fresh repo), start from HEAD.
    const real = git(root, ['rev-parse', '--path-format=absolute', '--git-path', 'index'], { allowFail: true });
    if (real && existsSync(real)) copyFileSync(real, env.GIT_INDEX_FILE);
    else run(['read-tree', 'HEAD']);
    run(['add', '-A']);
    return run(['write-tree']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Lines changed between two trees or commits, excluding files ignored by pr.ignore.
// onlyIn: a ref — paths absent from it are skipped (e.g. files that existed only in the reviewed tree).
export function changedLines(root, from, to, ignore = [], { onlyIn = null } = {}) {
  const out = git(root, ['diff', '--numstat', from, to], { allowFail: true });
  if (out === null) return null;
  const res = ignore.map(globToRegex);
  const kept = onlyIn ? new Set((git(root, ['ls-tree', '-r', '--name-only', onlyIn], { allowFail: true }) || '').split('\n').filter(Boolean)) : null;
  let total = 0;
  for (const line of out ? out.split('\n') : []) {
    const [a, d, ...rest] = line.split('\t');
    const file = rest.join('\t');
    if (a === '-' || res.some((r) => r.test(file)) || (kept && !kept.has(file))) continue;
    total += Number(a) + Number(d);
  }
  return total;
}

// Files touched by the branch: diff vs the base (uncommitted included) and new non-ignored files.
// Deleted files are excluded: a linter or test runner would fail on them.
export function changedFiles(root, base = diffBase(root)) {
  const listed = [
    ...(base ? (git(root, ['diff', '--name-only', base], { allowFail: true }) || '').split('\n') : []),
    ...(git(root, ['ls-files', '--others', '--exclude-standard'], { allowFail: true }) || '').split('\n'),
  ];
  return [...new Set(listed.filter(Boolean))].filter((f) => existsSync(join(root, f))).sort();
}

// Token usage of a session from its transcript (Claude Code JSONL), from a given date on. The same
// message may appear several times (streaming): deduplicated by id.
// Only the main session is counted here: subagents have their own transcripts (see subagentUsage).
const USAGE_KEYS = ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'];

export function emptyUsage() {
  return { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, messages: 0 };
}

export function usageTotal(usage) {
  return usage ? USAGE_KEYS.reduce((n, k) => n + (Number(usage[k]) || 0), 0) : 0;
}

// Model family of a transcript message (`claude-opus-…` → opus): what its tokens cost.
export function modelFamily(model) {
  return /(fable|opus|sonnet|haiku)/i.exec(String(model || ''))?.[1].toLowerCase() || 'other';
}

function addUsage(into, usage) {
  for (const k of USAGE_KEYS) into[k] += Number(usage[k]) || 0;
  // The part of the cache writes made for one hour (priced higher): Claude Code reports it in
  // usage.cache_creation; kept apart, already counted in cache_creation_input_tokens.
  const write1h = Number(usage.cache_creation_1h_input_tokens ?? usage.cache_creation?.ephemeral_1h_input_tokens) || 0;
  if (write1h) into.cache_creation_1h_input_tokens = (into.cache_creation_1h_input_tokens || 0) + write1h;
  into.messages += usage.messages ?? 1;
  // Per model family, when known (cost dashboard): merged the same way.
  for (const [m, u] of Object.entries(usage.by_model || {})) {
    into.by_model ||= {};
    into.by_model[m] = addUsage(into.by_model[m] || emptyUsage(), u);
  }
  return into;
}

export function readUsage(text, from, seen, usage = emptyUsage()) {
  for (const line of text.split('\n')) {
    if (!line.includes('"usage"')) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const msg = entry.message;
    if (!msg?.usage || (entry.timestamp && Date.parse(entry.timestamp) < from)) continue;
    const id = msg.id || entry.uuid;
    if (id && seen.has(id)) continue;
    if (id) seen.add(id);
    addUsage(usage, msg.model ? { ...msg.usage, by_model: { [modelFamily(msg.model)]: msg.usage } } : msg.usage);
  }
  return usage;
}

export function subagentTranscripts(file) {
  const dir = join(file.replace(/\.jsonl$/, ''), 'subagents');
  const found = [];
  const walk = (d) => {
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isDirectory()) walk(join(d, e.name));
      else if (/^agent-.+\.jsonl$/.test(e.name)) found.push(join(d, e.name));
    }
  };
  walk(dir);
  return found.sort();
}

