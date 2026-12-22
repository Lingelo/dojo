// Kaizen — no weakening: the moves that make a check pass by lowering it, read from a diff. Used by
// weakening-gate.mjs (before `git commit`, and at the end of a turn) and by `kaizen weakening scan` (CI).
//
// Heuristics, on purpose: regex-shallow, per file and NET — a refactor that moves, renames or rewrites
// tests and assertions keeps its counts and passes; only a net loss speaks. Tightening is silent.
//
//   test_deleted        a test file deleted (not moved: a deleted and an added test file with the same
//                       name are one file)
//   test_disabled       skip / only / todo markers added in a test file (JS/TS, Python, Go, JVM, .NET,
//                       Rust, Ruby, PHP, Swift)
//   tests_removed       fewer test declarations in a test file than before
//   assertions_removed  fewer assertion lines in a test file that stays
//   threshold_lowered   a coverage minimum lowered or removed, a maximum (max-warnings…) raised or removed,
//                       in a quality configuration (jest, vitest, nyc, c8, pytest/coverage, CI…)
//   ci_disabled         continue-on-error: true, allow_failure: true, `if: false`, `when: never` added to
//                       CI, or a CI file deleted
//   ci_step_removed     fewer check commands (test, lint, typecheck, coverage…) in a CI file
//   failure_ignored     `|| true` (or `|| exit 0`, `; true`) added to a check command in CI, package.json,
//                       a Makefile or a task runner
//   risk_lowered        a spec's `Risk:` tier lowered (critical → routine…), its line removed while the default
//                       is lower, or a lower one added to an existing spec (1.6.0)
//
// Not covered, and said in the docs: an assertion made weaker (toEqual → toBeTruthy), a test emptied but
// kept, a script changed to `echo ok`, suppression comments (agent-skills' floor guard).

import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { TIERS, isSpecFile, readRisk, riskAt, tierRank } from './agentskills.mjs';
import { git, globToRegex } from './lib.mjs';

const CODE_EXT = /\.(m?[jt]sx?|c[jt]s|py|go|java|kts?|scala|groovy|cs|fs|vb|rs|rb|php|swift|exs?|erl|clj|dart|c|cc|cpp|h|hpp|m|mm|lua|r|jl|feature)$/i;
const TEST_PATH = /(^|\/)(tests?|__tests__|specs?|e2e|cypress|playwright|androidTest|integration[-_]?tests?)\/|[._-](test|spec|tests|specs|e2e|cy)\.[a-z0-9]+$|(^|\/)test_[^/]+\.py$|_(test|spec)\.[a-z0-9]+$|(Tests?|Spec|IT)\.(java|kts?|scala|groovy|cs|swift|php)$/;
const NOT_TEST = /(^|\/)(fixtures?|__fixtures__|__snapshots__|testdata|__mocks__)\//;
const CI_PATH = /(^|\/)\.github\/workflows\/[^/]+\.ya?ml$|(^|\/)\.gitlab-ci\.ya?ml$|(^|\/)\.gitlab\/ci\/.+\.ya?ml$|(^|\/)\.circleci\/.+\.ya?ml$|(^|\/)azure-pipelines[^/]*\.ya?ml$|(^|\/)Jenkinsfile$|(^|\/)bitbucket-pipelines\.ya?ml$|(^|\/)\.buildkite\/.+\.ya?ml$|(^|\/)\.travis\.ya?ml$|(^|\/)\.woodpecker(\.ya?ml|\/.+\.ya?ml)$/;
const RUNNER_FILE = /(^|\/)(package\.json|Makefile|GNUmakefile|[^/]+\.mk|justfile|Justfile|Taskfile\.ya?ml|tox\.ini|noxfile\.py|lefthook\.ya?ml|\.pre-commit-config\.ya?ml)$/;
// Quality configuration: data files anywhere (but Kaizen's own), and code files named as configuration.
const CONFIG_DATA = /\.(json|jsonc|json5|toml|ini|cfg|ya?ml|xml|gradle|properties)$|(^|\/)(\.coveragerc|\.nycrc|\.c8rc|Makefile|Jenkinsfile)$/;
const CONFIG_CODE = /(^|\/)[^/]*(config|rc|setup)[^/]*\.(m?[jt]s|c[jt]s)$|(^|\/)(jest|vitest|vite|karma|nyc|c8|stryker|playwright|cypress)\.[^/]+$/i;
const COVERAGE_FILE = /(jest|vitest|vite|karma|nyc|c8|coverage|codecov|stryker|package\.json|\.nycrc|\.c8rc|pyproject|setup\.cfg|tox\.ini|jacoco|pom\.xml|build\.gradle|\.github\/workflows|gitlab-ci)/i;

const matches = (globs, p) => (globs || []).some((g) => globToRegex(g).test(p));
export const isTestFile = (p, config) => !/\.(md|mdx|txt|rst)$/i.test(p) && (matches(config?.weakening?.tests, p) || (CODE_EXT.test(p) && TEST_PATH.test(p) && !NOT_TEST.test(p)));
export const isCiFile = (p, config) => CI_PATH.test(p) || matches(config?.weakening?.ci, p);
// A file the analysis reads at all (the commit hook asks for it to be committed apart from the command
// that writes it).
export const isAnalysed = (p, config) => !matches(config?.weakening?.ignore, p) && !/(^|\/)\.kaizen\//.test(p) && (isTestFile(p, config) || isCiFile(p, config) || RUNNER_FILE.test(p) || CONFIG_DATA.test(p) || CONFIG_CODE.test(p));

// --- Patterns -------------------------------------------------------------------------------------

const COMMENT = /^\s*(\/\/|\/\*|\*(?!\*)|#(?!\[)|--\s|<!--|;)/;
const SKIP = [
  /\b(it|test|describe|context|suite|specify|scenario)\.(skip|only|todo|fixme)\b/,
  /(^|[^\w.])(xit|xtest|xdescribe|xcontext|xspecify|xscenario|fit|fdescribe|fcontext)\s*\(/,
  /[{,]\s*(skip|todo|only)\s*:\s*(true|['"`])/,
  /\bt\.(skip|todo)\s*\(|\bthis\.skip\s*\(\s*\)/,
  /\bt\.Skip(Now|f)?\s*\(/,
  /@(pytest\.mark\.(skip|skipif|xfail)|unittest\.(skip\w*|expectedFailure))\b|\bpytest\.(skip|xfail)\s*\(|\bself\.skipTest\s*\(/,
  /@(Disabled|Ignore|Ignored)\b|\[(Ignore|Explicit)\b|\bSkip\s*=\s*["@$]/,
  /#\[ignore\b/,
  /^\s*(skip|pending)(\s*\(|\s*['"]|\s*$)/,
  /\bmarkTest(Skipped|Incomplete)\s*\(|\bXCTSkip\b/,
];
const DECL = [
  /(?<![\w.$])[xf]?(it|test|specify|scenario)(\.\w+)*\s*\(\s*['"`]/,
  /^\s*(async\s+)?def\s+test\w*/,
  /\bfunc(tion)?\s+(\(\w+\s+\*?\w+\)\s+)?[Tt]est\w*\s*\(/,
  /@(Test|ParameterizedTest|RepeatedTest|TestFactory|test)\b/,
  /#\[(\w+::)?test\]/,
  /\[(Fact|Theory|Test|TestMethod|TestCase)\b/,
  /^\s*(it|specify|scenario)\s+['"]/,
];
const ASSERT = /\b(expect|assert\w*|XCTAssert\w*|verify)\s*[(!]|\b(assert|require|should|expect|chai)\s*\.\s*\w+|\.should\b|^\s*assert\s|\bt\.(Error|Errorf|Fatal|Fatalf|Fail|FailNow)\s*\(|\bassert_\w+\b|\bmust_\w+\b|\brefute\w*\b/;
const CI_OFF = [/^\s*-?\s*continue-on-error:\s*(true|['"]true['"])\s*$/, /^\s*-?\s*allow_failure:\s*(true|['"]true['"])\s*$/, /^\s*-?\s*if:\s*(false|['"]false['"]|\$\{\{\s*false\s*\}\})\s*$/, /^\s*-?\s*when:\s*never\s*$/];
const CHECK = /\b(test|tests|lint|typecheck|type-check|tsc|eslint|biome|ruff|flake8|pylint|mypy|pyright|pytest|jest|vitest|mocha|rspec|phpunit|clippy|vet|coverage|audit|verify|check)\b/;
const RUNNER = /\b(npm|pnpm|yarn|npx|bunx?|node|make|go|cargo|python3?|pytest|mvnw?|gradlew?|bundle|rake|tox|nox|uv|poetry|just|task|dotnet|swift|composer|php|ruff|mypy|eslint|tsc|jest|vitest|biome)\b|vendor\/bin\//;
const IGNORED = /\|\|\s*(?:true\b|:(?![\w:])|exit\s+0\b)|;\s*(true|exit\s+0)\s*['"]?,?\s*$/;
// A command whose failure does not matter: cleaning up, not checking.
const CLEANUP = /(^|["'\s:])(rm|rmdir|mkdir|cp|mv|ln|touch|chmod|chown|echo|printf|kill|pkill|killall|docker\s+(rm|stop|kill))\s/;
const LABEL = /^\s*-?\s*(name|description|title):/;
// One test declaration run on a table: several cases folded into one is not fewer tests.
const PARAM = /\.each\s*[(`]|@pytest\.mark\.parametrize\b|@parameterized\b|@ParameterizedTest\b|@(CsvSource|ValueSource|MethodSource|EnumSource)\b|\[(Theory|InlineData|TestCase|TestCaseSource|DataRow)\b|\bt\.Run\s*\(|^\s*where:\s*$/;

// Unambiguous coverage keys count anywhere in a quality configuration; `threshold`, `minimum`, `break`
// also name product data (JSON Schema, autoscalers…) and only count in a coverage configuration.
const MIN_STRONG = /^(fail[_-]?under|cov[_-]?fail[_-]?under|min[_-]?coverage|minimum[_-]?coverage|coverage[_-]?(threshold|min|minimum)|min[_-]?score|minimum[_-]?score|fail[_-]?if[_-]?coverage[_-]?below|mutation[_-]?threshold|minimumcoverage|coveredratio)$/i;
const MIN_AMBIGUOUS = /^(threshold|thresholds|minimum|break)$/i;
const MIN_GENERIC = /^(lines|branches|functions|statements|global|perfile)$/i;
const MAX = /^(max[_-]?warnings|max[_-]?complexity|max[_-]?issues|max[_-]?violations|max[_-]?failures|allowed[_-]?failures|max[_-]?allowed[_-]?failures)$/i;

const code = (text) => !COMMENT.test(text);
const count = (list, test) => list.filter((l) => code(l.text) && test(l.text)).length;
const first = (list, test) => list.find((l) => code(l.text) && test(l.text));
const anyOf = (patterns) => (t) => patterns.some((re) => re.test(t));

// Thresholds on a line: [{ key, n, dir }] — dir 'min' (lowering weakens) or 'max' (raising weakens).
function thresholds(text, generic) {
  const out = [];
  for (const m of text.matchAll(/["']?([A-Za-z_][\w.-]*)["']?\s*[:=]\s*["']?(\d+(?:\.\d+)?)/g)) {
    const key = m[1].split('.').pop().replace(/^-+/, '');
    if (MAX.test(key)) out.push({ key: key.toLowerCase(), n: Number(m[2]), dir: 'max' });
    else if (MIN_STRONG.test(key) || (generic && (MIN_AMBIGUOUS.test(key) || MIN_GENERIC.test(key)))) out.push({ key: key.toLowerCase(), n: Number(m[2]), dir: 'min', strong: !MIN_GENERIC.test(key) });
  }
  for (const m of text.matchAll(/--max-warnings[=\s]+(\d+)/g)) if (!out.some((o) => o.key === 'max-warnings')) out.push({ key: 'max-warnings', n: Number(m[1]), dir: 'max' });
  return out;
}

// --- Diff ---------------------------------------------------------------------------------------------

// A unified diff (git diff -U0 -M) → [{ path, oldPath, status, added: [{line, text}], removed: [...] }].
export function parseDiff(text) {
  const files = [];
  let cur = null;
  let inHeader = false;
  let oldLine = 0;
  let newLine = 0;
  const strip = (s) => s.replace(/^[ab]\//, '').replace(/\t$/, '');
  for (const raw of String(text || '').split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (line.startsWith('diff --git ')) {
      const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      cur = { path: m ? m[2] : '', oldPath: m ? m[1] : '', status: 'modified', added: [], removed: [] };
      files.push(cur);
      inHeader = true;
      continue;
    }
    if (!cur) continue;
    if (line.startsWith('@@')) {
      inHeader = false;
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
      if (m) [oldLine, newLine] = [Number(m[1]), Number(m[2])];
      continue;
    }
    if (inHeader) {
      if (line.startsWith('new file mode')) cur.status = 'added';
      else if (line.startsWith('deleted file mode')) cur.status = 'deleted';
      else if (line.startsWith('rename from ')) [cur.oldPath, cur.status] = [line.slice(12), 'renamed'];
      else if (line.startsWith('rename to ')) cur.path = line.slice(10);
      else if (line.startsWith('--- ') && line !== '--- /dev/null') cur.oldPath = strip(line.slice(4));
      else if (line.startsWith('+++ ')) {
        if (line === '+++ /dev/null') [cur.path, cur.status] = [cur.oldPath, 'deleted'];
        else cur.path = strip(line.slice(4));
      }
      continue;
    }
    if (line.startsWith('+')) cur.added.push({ line: newLine++, text: line.slice(1) });
    else if (line.startsWith('-')) cur.removed.push({ line: oldLine++, text: line.slice(1) });
    else if (line.startsWith(' ')) {
      oldLine++;
      newLine++;
    }
  }
  return files;
}

function untracked(root, paths = []) {
  const out = git(root, ['-c', 'core.quotePath=false', 'ls-files', '--others', '--exclude-standard', '--', ...paths], { allowFail: true });
  return out ? out.split('\n').filter(Boolean) : [];
}

function asAdded(root, rel) {
  try {
    if (statSync(join(root, rel)).size > 1024 * 1024) return null;
    const text = readFileSync(join(root, rel), 'utf8');
    if (text.includes('\0')) return null;
    return { path: rel, oldPath: rel, status: 'added', added: text.replace(/\r\n?/g, '\n').split('\n').map((t, i) => ({ line: i + 1, text: t })).filter((l, i, a) => i < a.length - 1 || l.text), removed: [] };
  } catch {
    return null;
  }
}

// The changes a scan covers, as parsed files:
//   staged    the index (what `git commit` records)
//   worktree  tracked changes vs HEAD (staged included), optionally limited to paths
//   untrackedFiles  new files, read whole (limited to paths)
//   base      the branch since its merge-base with <base> (CI, before a push)
// A modified spec file gets its whole text on both sides (`before`, `after`): its tier is read from its
// header, which a -U0 diff does not show. `after` is a ref (`HEAD`), `:` for the index, or null for the
// working tree. Unreadable → left out, and findWeakening falls back to the changed lines.
function withSides(root, files, before, after, env) {
  const show = (spec) => git(root, ['show', spec], { allowFail: true, env });
  for (const f of files) {
    if (!isSpecFile(f.path) || f.status === 'added' || f.status === 'deleted') continue;
    const old = show(`${before}:${f.oldPath || f.path}`);
    let now = null;
    if (after === null) {
      try {
        now = readFileSync(join(root, f.path), 'utf8');
      } catch {}
    } else now = show(`${after}:${f.path}`);
    if (old !== null && now !== null) Object.assign(f, { before: old, after: now });
  }
  return files;
}

// What the tier in effect depends on, on one side of a change (`ref`: a commit, `` the index, null the
// working tree): a new active delta spec, a Status flipped or the plan pointing elsewhere lowers it with
// no Risk: line changed (review of 1.6.0). Read when a spec or the plan is part of the change.
function withEffect(root, files, before, after, env) {
  if (!files.some((f) => [f.path, f.oldPath].some((p) => p && (isSpecFile(p) || p === 'tasks/plan.md')))) return files;
  const side = (ref) => {
    const names = ref === null ? readdirSync(root) : (git(root, ref ? ['ls-tree', '--name-only', ref] : ['ls-files'], { allowFail: true, env }) || '').split('\n').filter((n) => !n.includes('/'));
    const texts = {};
    for (const rel of ['SPEC.md', 'docs/SPEC.md', 'tasks/plan.md', ...names.filter((n) => /^SPEC-.+\.md$/.test(n))]) {
      const t = ref !== null ? git(root, ['show', `${ref}:${rel}`], { allowFail: true, env }) : existsSync(join(root, rel)) ? readFileSync(join(root, rel), 'utf8') : null;
      if (t !== null) texts[rel] = t;
    }
    return { names, texts };
  };
  files.effect = { before: side(before), after: side(after) };
  return files;
}

export function collectChanges(root, { staged = false, worktree = false, untrackedFiles = false, paths = [], base = null } = {}) {
  const diff = (args) => git(root, ['-c', 'core.quotePath=false', 'diff', '--no-color', '--no-ext-diff', '-M', '-U0', ...args], { allowFail: true }) || '';
  const files = [];
  let sides = null;
  if (base) {
    const mb = git(root, ['merge-base', base, 'HEAD'], { allowFail: true });
    if (!mb) throw new Error(`no merge-base between ${base} and HEAD`);
    files.push(...withSides(root, parseDiff(diff([`${mb}..HEAD`])), mb, 'HEAD'));
    sides = [mb, 'HEAD'];
  }
  const hasHead = Boolean(git(root, ['rev-parse', '--verify', '--quiet', 'HEAD'], { allowFail: true }));
  if (worktree && hasHead) files.push(...withSides(root, parseDiff(diff(['HEAD', '--', ...paths])), 'HEAD', null));
  else if (staged || worktree) files.push(...(hasHead ? withSides(root, parseDiff(diff(['--cached'])), 'HEAD', '') : parseDiff(diff(['--cached']))));
  if (hasHead && (staged || worktree)) sides = ['HEAD', worktree ? null : ''];
  if (untrackedFiles) for (const f of untracked(root, paths)) {
    const a = asAdded(root, f);
    if (a) files.push(a);
  }
  return sides ? withEffect(root, files, ...sides) : files;
}

// The changes `git commit` will record, as parsed files: the index as it is (deletions staged in an
// earlier call included), plus what the same command adds first (`plan`: secrets.mjs commitPlan) and
// `plan.removed` (a `git rm` before the commit). Simulated in a copy of the index (GIT_INDEX_FILE): the
// real one is never touched. Paths the command names are relative to `cwd` (or absolute: commitPlan with
// a cwd); `plan.removed` and `plan.moved` ([from, to], a `git mv`) are relative to the root. Paths given
// to `commit` without -i (`plan.only`) commit those paths alone, from HEAD — as git does — with what
// the same command removes or moves under them. Should git fail on the copy (an unusual index format), nothing
// is read and the commit passes: a broken gate never blocks.
export function commitChanges(root, plan = {}, cwd = root) {
  const where = git(root, ['rev-parse', '--git-path', 'index'], { allowFail: true });
  if (!where) return collectChanges(root, { staged: true });
  const real = resolve(root, where);
  const dir = mkdtempSync(join(tmpdir(), 'kaizen-index-'));
  const index = join(dir, 'index');
  try {
    if (existsSync(real)) copyFileSync(real, index);
    const env = { GIT_INDEX_FILE: index };
    const paths = plan.paths || [];
    // A word read as a path but naming nothing (a message the reader split wrong, `$(…)`) must not narrow
    // the commit: --only only when every path is in the worktree or the index — else the whole index.
    const known = (p) => existsSync(resolve(cwd, p)) || git(cwd, ['ls-files', '--error-unmatch', '--', p], { allowFail: true }) !== null;
    const only = plan.only && plan.commitPaths?.length && plan.commitPaths.every(known);
    // With --only, what the same command removes or moves counts where a commit path covers it.
    const covers = (rel) => !only || plan.commitPaths.some((p) => {
      const a = resolve(root, rel);
      const b = resolve(cwd, p);
      return a === b || a.startsWith(b.endsWith(sep) ? b : b + sep);
    });
    if (only) {
      const hasHead = Boolean(git(root, ['rev-parse', '--verify', '--quiet', 'HEAD'], { allowFail: true }));
      git(root, hasHead ? ['read-tree', 'HEAD'] : ['read-tree', '--empty'], { allowFail: true, env });
      for (const p of plan.commitPaths) git(cwd, ['add', '-A', '--', p], { allowFail: true, env });
    } else if (plan.worktree) {
      const mode = plan.untrackedFiles ? '-A' : '-u';
      if (paths.length) for (const p of paths) git(cwd, ['add', mode, '--', p], { allowFail: true, env });
      else git(root, ['add', mode], { allowFail: true, env });
    }
    const removed = (plan.removed || []).filter(covers);
    if (removed.length) git(root, ['rm', '-q', '-r', '--cached', '--ignore-unmatch', '--', ...removed], { allowFail: true, env });
    // `git mv a b`: the entry of a, under b (the files have not moved yet when the hook runs).
    for (const [from, to] of (plan.moved || []).filter(([f, t]) => covers(f) || covers(t))) {
      const entry = /^(\d+) ([0-9a-f]+) 0\t/.exec(git(root, ['ls-files', '-s', '--', from], { allowFail: true, env }) || '');
      if (!entry) continue;
      git(root, ['rm', '-q', '--cached', '--', from], { allowFail: true, env });
      git(root, ['update-index', '--add', '--cacheinfo', `${entry[1]},${entry[2]},${to}`], { allowFail: true, env });
    }
    const out = git(root, ['-c', 'core.quotePath=false', 'diff', '--no-color', '--no-ext-diff', '-M', '-U0', '--cached'], { allowFail: true, env }) || '';
    const hasHead = Boolean(git(root, ['rev-parse', '--verify', '--quiet', 'HEAD'], { allowFail: true }));
    return hasHead ? withEffect(root, withSides(root, parseDiff(out), 'HEAD', '', env), 'HEAD', '', env) : parseDiff(out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// --- Findings -------------------------------------------------------------------------------------

const base = (p) => p.split('/').pop();

// A deleted test file and an added one with the same name are a move: one logical file.
function pairMoves(files, config) {
  const out = [];
  const added = files.filter((f) => f.status === 'added' && isTestFile(f.path, config));
  const used = new Set();
  for (const f of files) {
    if (used.has(f)) continue;
    if (f.status === 'deleted' && (isTestFile(f.path, config) || isCiFile(f.path, config))) {
      const twin = (isTestFile(f.path, config) ? added : files.filter((x) => x.status === 'added' && isCiFile(x.path, config))).find((a) => !used.has(a) && base(a.path) === base(f.path));
      if (twin) {
        used.add(twin);
        out.push({ path: twin.path, oldPath: f.path, status: 'renamed', added: twin.added, removed: f.removed });
        continue;
      }
    }
    out.push(f);
  }
  return out;
}

export function findWeakening(files, config) {
  const ignore = config?.weakening?.ignore || [];
  const findings = [];
  const add = (kind, file, at, detail) => findings.push({ kind, file, line: at?.line ?? null, removed: Boolean(at?.removed), detail });
  const kept = files.filter((f) => !/(^|\/)\.kaizen\//.test(f.path) && !matches(ignore, f.path) && !(f.oldPath && f.status === 'deleted' && matches(ignore, f.oldPath)));
  for (const f of pairMoves(kept, config)) {
    const p = f.path;
    const at = (l, removed = false) => (l ? { line: l.line, removed } : null);
    if (isTestFile(p, config)) {
      if (f.status === 'deleted') {
        add('test_deleted', p, null, `test file deleted (${count(f.removed, anyOf(DECL))} test(s))`);
        continue;
      }
      const isSkip = anyOf(SKIP);
      const skips = count(f.added, isSkip) - count(f.removed, isSkip);
      if (skips > 0) {
        const l = first(f.added, isSkip);
        const marker = SKIP.map((re) => re.exec(l.text)?.[0]).find(Boolean)?.trim();
        add('test_disabled', p, at(l), `${marker} added${skips > 1 ? ` (${skips} tests)` : ''}`);
      }
      // Cases folded into a parametrized test: the counts drop, the tests do not (a false negative when
      // the same commit also drops another test — documented).
      const folded = count(f.added, (t) => PARAM.test(t)) > count(f.removed, (t) => PARAM.test(t));
      if (f.status !== 'added' && !folded) {
        const isDecl = anyOf(DECL);
        const lostTests = count(f.removed, isDecl) - count(f.added, isDecl);
        if (lostTests > 0) add('tests_removed', p, at(first(f.removed, isDecl), true), `${lostTests} test(s) fewer`);
        const isAssert = (t) => ASSERT.test(t);
        const lost = count(f.removed, isAssert) - count(f.added, isAssert);
        if (lost > 0) add('assertions_removed', p, at(first(f.removed, isAssert), true), `${lost} assertion(s) fewer`);
      }
      continue;
    }
    // A spec's risk tier lowered (1.6.0): less human reading for the same change. A new spec declares its
    // tier, it lowers nothing; a line removed falls back to risk.default, a line added replaces it.
    if (isSpecFile(p) && f.status !== 'added' && f.status !== 'deleted') {
      // An invalid value is applied as critical by the gates (agentskills.mjs riskOf): read the same way.
      const tierOfLine = (text) => {
        const r = readRisk(text);
        return r.declared || (r.invalid !== null ? 'critical' : null);
      };
      const tierIn = (list) => list.map((l) => ({ l, t: tierOfLine(l.text) })).filter((x) => x.t).pop();
      const def = TIERS.includes(config?.risk?.default) ? config.risk.default : 'routine';
      if (typeof f.before === 'string' && typeof f.after === 'string') {
        // Both sides known: the tier of each header, as riskOf reads it — a body line saying "Risk:" is
        // no tier, and a heading pushed above the line (it leaves the header) lowers it too.
        const from = tierOfLine(f.before) || def;
        const to = tierOfLine(f.after) || def;
        const plus = tierIn(f.added);
        const minus = tierIn(f.removed);
        const stated = tierOfLine(f.after) !== null;
        if (tierRank(to) < tierRank(from)) add('risk_lowered', p, plus ? at(plus.l) : minus ? at(minus.l, true) : null, `Risk ${from} → ${to}${stated ? '' : ' (no tier in the header: risk.default)'}`);
        continue;
      }
      const was = tierIn(f.removed);
      const now = tierIn(f.added);
      if (was || now) {
        const from = was ? was.t : def;
        const to = now ? now.t : def;
        if (tierRank(to) < tierRank(from)) add('risk_lowered', p, now ? at(now.l) : at(was.l, true), `Risk ${from} → ${to}${now ? '' : ' (line removed: risk.default)'}`);
      }
    }
    if (/\.(md|mdx|txt|rst)$/i.test(p)) continue;
    const ci = isCiFile(p, config);
    if (ci && f.status === 'deleted') {
      add('ci_disabled', p, null, 'CI file deleted');
      continue;
    }
    if (CONFIG_DATA.test(p) || CONFIG_CODE.test(p) || ci) {
      const generic = COVERAGE_FILE.test(p);
      const was = f.removed.filter((l) => code(l.text)).flatMap((l) => thresholds(l.text, generic).map((t) => ({ ...t, l })));
      const now = f.added.filter((l) => code(l.text)).flatMap((l) => thresholds(l.text, generic).map((t) => ({ ...t, l })));
      for (const w of was) {
        const i = now.findIndex((n) => n.key === w.key);
        if (i < 0) {
          if (f.status !== 'deleted' && (w.dir === 'max' || w.strong)) add('threshold_lowered', p, at(w.l, true), `${w.key} ${w.n} removed`);
          continue;
        }
        const [n] = now.splice(i, 1);
        if (w.dir === 'min' ? n.n < w.n : n.n > w.n) add('threshold_lowered', p, at(n.l), `${w.key} ${w.n} → ${n.n}`);
      }
    }
    if (ci) {
      const isOff = anyOf(CI_OFF);
      if (count(f.added, isOff) > count(f.removed, isOff)) {
        const l = first(f.added, isOff);
        add('ci_disabled', p, at(l), `${l.text.trim()} added`);
      }
      // Check commands, not lines: `npm run lint && npm test` is two, as the two steps it replaces.
      const steps = (t) => (LABEL.test(t) ? 0 : t.split(/&&|\|\||;/).filter((s) => RUNNER.test(s) && CHECK.test(s)).length);
      const sum = (list) => list.filter((l) => code(l.text)).reduce((n, l) => n + steps(l.text), 0);
      const lostSteps = sum(f.removed) - sum(f.added);
      if (lostSteps > 0) add('ci_step_removed', p, at(first(f.removed, (t) => steps(t) > 0), true), `${lostSteps} check command(s) fewer`);
    }
    if (ci || RUNNER_FILE.test(p)) {
      // The command right before the `|| true` must be a check, not a cleanup.
      const isIgnored = (t) => {
        const m = IGNORED.exec(t);
        if (!m) return false;
        const cmd = t.slice(0, m.index).split(/&&|\|\||;/).pop();
        return CHECK.test(cmd) && !CLEANUP.test(cmd);
      };
      if (count(f.added, isIgnored) > count(f.removed, isIgnored)) {
        const l = first(f.added, isIgnored);
        add('failure_ignored', p, at(l), `${IGNORED.exec(l.text)[0].trim()} on a check`);
      }
    }
  }
  // The tier in effect on both sides: lowered by which spec is in effect, not only by a spec's own line.
  const e = files.effect;
  if (e && !findings.some((f) => f.kind === 'risk_lowered')) {
    const [from, to] = [e.before, e.after].map((s) => riskAt((rel) => s.texts[rel] ?? null, s.names, config));
    const changed = new Set(files.flatMap((f) => [f.path, f.oldPath]));
    const file = [to.spec, from.spec].find((p) => p && changed.has(p)) || to.spec || from.spec;
    if (tierRank(to.tier) < tierRank(from.tier)) add('risk_lowered', file, null, `Risk in effect ${from.tier} (${from.spec || 'risk.default'}) → ${to.tier} (${to.spec || 'risk.default'})`);
  }
  return findings;
}

// The same findings whatever their line numbers: the key of the override and of the Stop hook's memory.
export function fingerprint(findings) {
  const keys = findings.map((f) => `${f.kind}|${f.file}|${f.detail}`).sort();
  return createHash('sha1').update(keys.join('\n')).digest('hex').slice(0, 12);
}

export function formatWeakening(findings) {
  return findings.map((f) => `  ${f.file}${f.line ? `:${f.line}${f.removed ? ' (before)' : ''}` : ''} — ${f.kind}: ${f.detail}`).join('\n');
}
