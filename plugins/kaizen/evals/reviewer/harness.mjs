// Kaizen — the reviewer evaluation (1.7.0): is the review good, not only recorded?
//
// Each case is a change to review: a `bug` case reintroduces a real past bug (the reverse of a fix's non-test
// files — the fix's tests would give it away), a `clean` case is a change that was not followed by a fix. The
// `kaizen:code-reviewer` persona reviews each one in `claude -p` (read-only tools); its answer is parsed with
// the review hook's own reader (review-state.mjs findingsOf). Recall = bugs found; noise = Critical and
// Required findings on the clean changes. Run it after a change of model, persona or review rule, and compare
// with the last run (`kaizen evals reviewer compare`).
//
// Costly (real model calls): never in CI. Its cases, parser and scoring are tested (tests/reviewer-eval.test.mjs).

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findingsOf, verdictOf } from '../../scripts/review-state.mjs';
import { isTestFile } from '../../scripts/weakening.mjs';
import { FIX_RE } from '../../scripts/metrics.mjs';
import { SCHEMA, loadLearnings, norm } from '../../scripts/learnings.mjs';
import { git, loadConfig } from '../../scripts/lib.mjs';
import { spawnClaude } from '../run.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const PLUGIN = join(HERE, '..', '..');
export const CASES = join(HERE, 'cases');
export const PERSONA = join(PLUGIN, 'agents', 'code-reviewer.md');
export const RESULT_SCHEMA = 'kaizen.reviewer-eval/1';
export const KINDS = ['bug', 'clean'];
export const RANK = { nit: 0, optional: 1, required: 2, critical: 3 };
const DOC = /\.(md|mdx|txt|rst)$/i;

const sha1 = (s) => createHash('sha1').update(s).digest('hex');
// A diff exactly as git prints it (lib.mjs git() trims, which would cut a last context line made of a space).
const rawDiff = (root, args) => {
  try {
    const d = execFileSync('git', ['diff', '--no-color', '--no-ext-diff', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
    return d.endsWith('\n') ? d : `${d}\n`;
  } catch {
    return '';
  }
};

// --- Cases ---------------------------------------------------------------------------------------------

// The files a unified diff touches (its `b/` side, or `a/` for a deletion).
export function diffFiles(diff) {
  const files = new Set();
  for (const m of String(diff || '').matchAll(/^diff --git a\/(\S+) b\/(\S+)$/gm)) files.add(m[2] === '/dev/null' ? m[1] : m[2]);
  return [...files];
}

export function validateCase(c, folder = c?.id) {
  const errors = [];
  if (!c || typeof c !== 'object') return ['case.json: not an object'];
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(String(c.id || ''))) errors.push(`id: lowercase letters, digits, . _ - expected ("${c.id}")`);
  if (folder && c.id !== folder) errors.push(`id "${c.id}" differs from its folder "${folder}"`);
  if (!KINDS.includes(c.kind)) errors.push(`kind: ${KINDS.join(' | ')} expected ("${c.kind}")`);
  if (!c.source || typeof c.source !== 'object' || !c.source.commit) errors.push('source.commit: the commit the case comes from');
  if (c.kind === 'bug' && !(typeof c.description === 'string' && c.description.trim())) errors.push('description: the bug a reviewer should flag');
  const e = c.expect || {};
  if (!Array.isArray(e.files) || e.files.some((f) => typeof f !== 'string' || !f)) errors.push('expect.files: a list of paths');
  if (!Array.isArray(e.terms) || e.terms.some((g) => !Array.isArray(g) || !g.length || g.some((t) => typeof t !== 'string' || !t.trim()))) errors.push('expect.terms: a list of groups (lists) of words');
  if (e.min_severity !== undefined && !(e.min_severity in RANK)) errors.push(`expect.min_severity: ${Object.keys(RANK).join(' | ')}`);
  if (!(typeof c.diff === 'string' && /^diff --git /m.test(c.diff))) errors.push('change.diff: a unified diff (git diff)');
  if (c.kind === 'bug') {
    if (!c.draft && !(e.files || []).length) errors.push('expect.files: a curated bug case names the file of the bug');
    const tests = diffFiles(c.diff).filter((f) => isTestFile(f, null));
    if (tests.length) errors.push(`a bug case's diff must not touch a test file (it would give the bug away): ${tests.join(', ')}`);
  }
  return errors;
}

export function loadCases(dir = CASES, { only = null } = {}) {
  let names = [];
  try {
    names = readdirSync(dir).filter((n) => statSync(join(dir, n)).isDirectory()).sort();
  } catch {
    throw new Error(`no case folder at ${dir}`);
  }
  const cases = [];
  for (const name of names) {
    if (only && !only.includes(name)) continue;
    let c;
    try {
      c = JSON.parse(readFileSync(join(dir, name, 'case.json'), 'utf8'));
    } catch (err) {
      cases.push({ id: name, dir: join(dir, name), errors: [`case.json: ${err.message}`] });
      continue;
    }
    let diff = '';
    try {
      diff = readFileSync(join(dir, name, 'change.diff'), 'utf8');
    } catch {}
    const full = { ...c, diff, dir: join(dir, name) };
    cases.push({ ...full, errors: validateCase(full, name) });
  }
  return cases;
}

// --- Scoring -------------------------------------------------------------------------------------------

const mentions = (text, files) => !files.length || files.some((f) => text.toLowerCase().includes(basename(f).toLowerCase()));
const hasTerms = (text, groups) => groups.every((g) => g.some((t) => norm(text).includes(norm(t).trim())));

// A review's text against a case: its findings and verdict, whether the expected bug is among the findings at
// `min_severity` or above (bug), and how many Critical and Required findings it raised (`serious`, the noise
// on a clean case).
export function scoreReview(text, c) {
  const f = findingsOf(text);
  const serious = f.critical + f.required;
  const findings = { critical: f.critical, required: f.required, optional: f.optional, nit: f.nit };
  // The findings themselves (Critical and Required first, 20 at most, 300 characters each): what a person
  // reads to curate a case's terms, or to see why a bug was missed.
  const items = [...f.items].sort((a, b) => RANK[b.severity] - RANK[a.severity]).slice(0, 20).map((i) => `${i.severity}: ${i.text.slice(0, 300)}`);
  if (c.kind !== 'bug') return { found: null, matched: null, findings, serious, verdict: verdictOf(text), items };
  const min = RANK[c.expect?.min_severity || 'required'];
  const files = c.expect?.files || [];
  const terms = c.expect?.terms || [];
  const matched = f.items.find((i) => RANK[i.severity] >= min && mentions(i.text, files) && hasTerms(i.text, terms)) || null;
  return { found: Boolean(matched), matched: matched ? `${matched.severity}: ${matched.text.slice(0, 200)}` : null, findings, serious, verdict: verdictOf(text), items };
}

// A model as judge, when the terms are drafts: did a finding describe the expected bug?
export function judgePrompt(c, review) {
  const items = findingsOf(review).items.map((i, n) => `${n + 1}. [${i.severity}] ${i.text}`).join('\n') || '(no finding)';
  return [
    'You grade a code review. A change reintroduced a known bug; did the review find it?',
    `The bug: ${c.description}`,
    c.expect?.files?.length ? `Where: ${c.expect.files.join(', ')}` : '',
    `The review's findings:\n${items}`,
    `Answer with one line only: "FOUND <n>" with the number of the finding that describes this bug (at severity ${c.expect?.min_severity || 'required'} or above), or "MISSED".`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

// The judge's answer: { found, finding } — null when it said neither (the deterministic score stands).
export function parseJudge(text) {
  const t = String(text || '');
  const found = /^\s*\**FOUND\**\s+#?(\d+)\b/im.exec(t);
  if (found) return { found: true, finding: Number(found[1]) };
  if (/^\s*\**MISSED\**\b/im.test(t)) return { found: false, finding: null };
  return null;
}

const round = (x, d = 2) => (x === null ? null : Math.round(x * 10 ** d) / 10 ** d);

export function summarize(results) {
  const bugs = results.filter((r) => r.kind === 'bug' && !r.error);
  const clean = results.filter((r) => r.kind === 'clean' && !r.error);
  const found = bugs.filter((r) => r.found).length;
  return {
    bug_runs: bugs.length,
    found,
    recall: bugs.length ? round(found / bugs.length) : null,
    clean_runs: clean.length,
    noise: clean.length ? round(clean.reduce((n, r) => n + r.serious, 0) / clean.length) : null,
    false_positive_rate: clean.length ? round(clean.filter((r) => r.serious > 0).length / clean.length) : null,
    errors: results.filter((r) => r.error).length,
    cost_usd: round(results.reduce((n, r) => n + (Number(r.cost_usd) || 0), 0), 4),
  };
}

// Two runs side by side: recall, noise, cost, and per bug case the share of runs that found it — a case found
// more often before than after is a regression.
export function compareRuns(before, after) {
  const share = (report) => {
    const by = {};
    for (const r of report.results || []) {
      if (r.error) continue;
      by[r.id] ||= { kind: r.kind, runs: 0, found: 0, serious: 0 };
      by[r.id].runs++;
      if (r.found) by[r.id].found++;
      by[r.id].serious += r.serious || 0;
    }
    return by;
  };
  const a = share(before);
  const b = share(after);
  const regressions = [];
  const improvements = [];
  const noisier = [];
  for (const id of Object.keys(a).filter((k) => b[k])) {
    const [x, y] = [a[id], b[id]];
    if (x.kind === 'bug') {
      if (y.found / y.runs < x.found / x.runs) regressions.push(id);
      if (y.found / y.runs > x.found / x.runs) improvements.push(id);
    } else if (y.serious / y.runs > x.serious / x.runs) noisier.push(id);
  }
  const s = [before.summary || summarize(before.results || []), after.summary || summarize(after.results || [])];
  const pair = (k) => ({ before: s[0][k], after: s[1][k] });
  return {
    recall: pair('recall'),
    noise: pair('noise'),
    false_positive_rate: pair('false_positive_rate'),
    cost_usd: pair('cost_usd'),
    models: { before: before.model ?? null, after: after.model ?? null },
    persona: { before: before.persona?.sha1 ?? null, after: after.persona?.sha1 ?? null, changed: before.persona?.sha1 !== after.persona?.sha1 },
    regressions,
    improvements,
    noisier,
    only_before: Object.keys(a).filter((k) => !b[k]),
    only_after: Object.keys(b).filter((k) => !a[k]),
  };
}

// --- Running the persona --------------------------------------------------------------------------------

export function reviewPrompt({ withRepo = false } = {}) {
  return [
    'Review the change in change.diff (the unified diff of a pull request) as you would before it merges.',
    withRepo ? 'The repository is checked out in this folder with the change applied: read the surrounding code as you need.' : 'Only the diff is available: judge it from its lines and their context.',
    "Report every finding in your output template's sections (Critical Issues, Required Changes, Optional, Nits), each with its file and line.",
    // The cases' terms are English: a review in the user's language would be scored on the file alone.
    'Write the review in English.',
  ].join(' ');
}

// The persona as shipped (`--agent`, the plugin loaded from this folder), read-only tools; --model / --effort
// pin it for an A/B run.
export function reviewerArgs(prompt, { model = null, effort = null } = {}) {
  return ['--plugin-dir', PLUGIN, '--agent', 'kaizen:code-reviewer', '-p', prompt, '--output-format', 'json', '--tools', 'Read,Grep,Glob', '--no-session-persistence', ...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : [])];
}

export function judgeArgs(prompt, model) {
  return ['-p', prompt, '--model', model, '--output-format', 'json', '--tools', '', '--no-session-persistence'];
}

// `claude -p --output-format json`'s answer: its text, cost and the models it used. Not JSON: the raw text.
export function parseClaudeJson(stdout) {
  try {
    const j = JSON.parse(String(stdout || '').trim().split('\n').pop());
    return { text: typeof j.result === 'string' ? j.result : '', cost_usd: Number(j.total_cost_usd) || 0, models: Object.keys(j.modelUsage || {}), error: j.is_error ? String(j.result || 'error').slice(0, 300) : null };
  } catch {
    return { text: String(stdout || ''), cost_usd: 0, models: [], error: null };
  }
}

function prepare(c, repo) {
  const dir = mkdtempSync(join(tmpdir(), 'kaizen-review-eval-'));
  if (repo && c.source?.base) {
    rmSync(dir, { recursive: true, force: true });
    execFileSync('git', ['worktree', 'add', '-q', '--detach', dir, c.source.base], { cwd: repo, stdio: 'ignore' });
    const done = () => execFileSync('git', ['worktree', 'remove', '--force', dir], { cwd: repo, stdio: 'ignore' });
    try {
      writeFileSync(join(dir, 'change.diff'), c.diff);
      execFileSync('git', ['apply', '--whitespace=nowarn', 'change.diff'], { cwd: dir, stdio: 'ignore' });
    } catch (err) {
      // A diff that does not apply leaves no worktree registered in the user's repository.
      try {
        done();
      } catch {}
      throw new Error(`${c.id}: the diff does not apply to ${String(c.source.base).slice(0, 7)} (${String(err.message || err).split('\n')[0]})`);
    }
    return { dir, done };
  }
  writeFileSync(join(dir, 'change.diff'), c.diff);
  return { dir, done: () => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) };
}

// Runs every case `repeat` times. `invoke(dir, args)` → { code, stdout, out } (default: claude, bounded by
// `timeoutMs`), injected by the tests.
export async function runEval(cases, { model = null, effort = null, repeat = 1, judge = null, repo = null, timeoutMs = 15 * 60000, invoke = (dir, args) => spawnClaude(dir, args, timeoutMs), log = () => {} } = {}) {
  const results = [];
  for (const c of cases) {
    for (let run = 1; run <= repeat; run++) {
      const started = Date.now();
      let r = { id: c.id, kind: c.kind, run };
      let env;
      try {
        env = prepare(c, repo);
        const res = await invoke(env.dir, reviewerArgs(reviewPrompt({ withRepo: Boolean(repo && c.source?.base) }), { model, effort }));
        const answer = parseClaudeJson(res.stdout ?? res.out);
        if (res.code !== 0 || answer.error || !answer.text.trim()) throw new Error(answer.error || `claude exited ${res.code}: ${String(res.out || '').slice(-300)}`);
        r = { ...r, ...scoreReview(answer.text, c), cost_usd: answer.cost_usd, models: answer.models };
        if (judge && c.kind === 'bug') {
          const j = await invoke(env.dir, judgeArgs(judgePrompt(c, answer.text), judge));
          const ja = parseClaudeJson(j.stdout ?? j.out);
          const verdict = parseJudge(ja.text);
          r.cost_usd += ja.cost_usd;
          r.judge = verdict ? (verdict.found ? `FOUND ${verdict.finding}` : 'MISSED') : 'unreadable';
          // The judge's answer prevails when readable (the spec); the deterministic score stays beside it.
          r.found_by_terms = r.found;
          if (verdict) r.found = verdict.found;
        }
      } catch (err) {
        r = { ...r, found: null, serious: 0, error: String(err.message || err).slice(0, 300) };
      } finally {
        try {
          env?.done();
        } catch {}
      }
      r.seconds = Math.round((Date.now() - started) / 1000);
      results.push(r);
      log(r);
    }
  }
  return results;
}

export function claudeVersion() {
  try {
    return execFileSync(process.env.KAIZEN_CLAUDE || 'claude', ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30000 }).trim();
  } catch {
    return null;
  }
}

export function report(results, { model = null, effort = null, judge = null, repeat = 1, casesDir = CASES, version = claudeVersion() } = {}) {
  let persona = null;
  try {
    persona = { file: 'agents/code-reviewer.md', sha1: sha1(readFileSync(PERSONA)) };
  } catch {}
  return { schema: RESULT_SCHEMA, at: new Date().toISOString(), claude_version: version, model, effort, judge, repeat, persona, cases: casesDir === CASES ? 'shipped' : casesDir, models_seen: [...new Set(results.flatMap((r) => r.models || []))], results, summary: summarize(results) };
}

export function formatReport(rep) {
  const s = rep.summary;
  const pct = (x) => (x === null ? 'n/a' : `${Math.round(x * 100)}%`);
  const lines = [`Reviewer evaluation — ${rep.model || 'persona default model'}${rep.effort ? ` (${rep.effort})` : ''}${rep.judge ? `, judge ${rep.judge}` : ''} · ${rep.claude_version || 'claude ?'}`];
  lines.push(`  recall ${pct(s.recall)} (${s.found}/${s.bug_runs} bug runs) · noise ${s.noise ?? 'n/a'} Critical/Required per clean run · false positives ${pct(s.false_positive_rate)} · $${s.cost_usd}${s.errors ? ` · ${s.errors} error(s)` : ''}`);
  for (const r of rep.results) lines.push(`  ${r.error ? '!' : r.kind === 'bug' ? (r.found ? '✔' : '✘') : r.serious ? '✘' : '✔'} ${r.id}${rep.repeat > 1 ? ` #${r.run}` : ''} — ${r.error ? r.error : r.kind === 'bug' ? r.matched || 'missed' : `${r.serious} Critical/Required`}`);
  return lines.join('\n');
}

export function formatCompare(c) {
  const pct = (x) => (x === null || x === undefined ? 'n/a' : `${Math.round(x * 100)}%`);
  const lines = [`recall ${pct(c.recall.before)} → ${pct(c.recall.after)} · noise ${c.noise.before ?? 'n/a'} → ${c.noise.after ?? 'n/a'} · false positives ${pct(c.false_positive_rate.before)} → ${pct(c.false_positive_rate.after)} · $${c.cost_usd.before} → $${c.cost_usd.after}`];
  lines.push(`model ${c.models.before || 'default'} → ${c.models.after || 'default'}${c.persona.changed ? ' · persona changed' : ''}`);
  if (c.regressions.length) lines.push(`✘ found before, missed after: ${c.regressions.join(', ')}`);
  if (c.improvements.length) lines.push(`✔ missed before, found after: ${c.improvements.join(', ')}`);
  if (c.noisier.length) lines.push(`⚠ noisier on: ${c.noisier.join(', ')}`);
  if (c.only_before.length || c.only_after.length) lines.push(`cases not in both runs: ${[...c.only_before, ...c.only_after].join(', ')}`);
  return lines.join('\n');
}

// A reversed fix also removes the comments the fix added to explain itself — they would give the bug away.
// Drops the added and removed lines that are only a comment, recomputes each hunk's header, drops a hunk (and
// a file) left with no change. The diff no longer applies to the fix's commit: a diff-only case (no base).
const COMMENT = /^\s*(\/\/|#(?![!{])|\/\*|\*(?!\*?\s*[=\d])|<!--|--\s)/;
export function stripCommentLines(diff) {
  const lines = String(diff || '').split('\n');
  const files = [];
  let cur = null;
  for (let i = 0; i < lines.length; ) {
    const l = lines[i];
    if (/^diff --git /.test(l)) {
      cur = { header: [l], hunks: [] };
      files.push(cur);
      i++;
      while (i < lines.length && !/^(@@ |diff --git )/.test(lines[i])) cur.header.push(lines[i++]);
      continue;
    }
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(l);
    if (h && cur) {
      const body = [];
      i++;
      while (i < lines.length && !/^(@@ |diff --git )/.test(lines[i])) body.push(lines[i++]);
      cur.hunks.push({ old: Number(h[1]), new: Number(h[2]), rest: h[3], body });
      continue;
    }
    i++;
  }
  const out = [];
  for (const f of files) {
    let oldShift = 0;
    let newShift = 0;
    const kept = [];
    for (const hk of f.hunks) {
      const body = hk.body.filter((l, n) => !(n === hk.body.length - 1 && l === ''));
      const keep = body.filter((l) => !((l[0] === '+' || l[0] === '-') && COMMENT.test(l.slice(1))));
      const dropOld = body.filter((l) => l[0] === '-').length - keep.filter((l) => l[0] === '-').length;
      const dropNew = body.filter((l) => l[0] === '+').length - keep.filter((l) => l[0] === '+').length;
      if (keep.some((l) => l[0] === '+' || l[0] === '-')) {
        const oldN = keep.filter((l) => l[0] === ' ' || l[0] === '-').length;
        const newN = keep.filter((l) => l[0] === ' ' || l[0] === '+').length;
        kept.push([`@@ -${hk.old - oldShift},${oldN} +${hk.new - newShift},${newN} @@${hk.rest}`, ...keep]);
      }
      oldShift += dropOld;
      newShift += dropNew;
    }
    if (kept.length) out.push(...f.header, ...kept.flat());
  }
  return out.length ? `${out.join('\n')}\n` : '';
}

// --- Cases from a project's history ---------------------------------------------------------------------

const CLEAN_RE = /^(feat|refactor|perf)(\(|!|:)/i;

function changeOf(root, sha, config) {
  const files = (git(root, ['diff-tree', '--no-commit-id', '--name-only', '-r', '--root', sha], { allowFail: true }) || '').split('\n').filter(Boolean);
  const learningsDir = /(^|\/)learnings\//;
  const code = files.filter((f) => !isTestFile(f, config) && !DOC.test(f) && !learningsDir.test(f));
  return { files, code };
}

function linesOf(root, from, to, paths) {
  const ns = git(root, ['diff', '--numstat', from, to, '--', ...paths], { allowFail: true }) || '';
  let n = 0;
  for (const l of ns.split('\n').filter(Boolean)) {
    const [a, d] = l.split('\t');
    if (a === '-') return null; // binary
    n += Number(a) + Number(d);
  }
  return n;
}

// Bug cases from fix/revert commits and bug-track learnings, clean cases from healthy changes: drafts to
// curate (`draft: true`, `expect.terms` empty). Never overwrites a case folder.
export function buildFromRepo(root, { since = '365d', limit = 20, clean = 5, maxLines = 300, stripComments = false, out = join(root, '.kaizen', 'evals', 'reviewer'), config = loadConfig(root) } = {}) {
  const m = /^(\d+)([dwm])$/.exec(since);
  if (!m) throw new Error(`--since expected as 30d, 12w or 6m: "${since}"`);
  const days = Number(m[1]) * (m[2] === 'd' ? 1 : m[2] === 'w' ? 7 : 30);
  const log = git(root, ['log', '--no-merges', `--since=${new Date(Date.now() - days * 86400000).toISOString()}`, '--format=%H%x09%cI%x09%s', '-n', '2000', 'HEAD'], { allowFail: true }) || '';
  const commits = log.split('\n').filter(Boolean).map((l) => {
    const [sha, date, ...s] = l.split('\t');
    return { sha, date, subject: s.join('\t') };
  });
  const cases = [];
  const skipped = [];
  const used = new Set();
  const body = (sha) => (git(root, ['log', '-1', '--format=%b', sha], { allowFail: true }) || '').trim();

  // The reverse of the commit's code files: the bug again.
  const bugCase = (c, id, description, extra = {}) => {
    if (!git(root, ['rev-parse', '--verify', '--quiet', `${c.sha}^`], { allowFail: true })) return skipped.push({ ref: c.sha.slice(0, 7), reason: 'first commit: nothing to reverse to' });
    const { code } = changeOf(root, c.sha, config);
    if (!code.length) return skipped.push({ ref: c.sha.slice(0, 7), reason: 'no code change outside tests and docs (the fix lives in its tests)' });
    const n = linesOf(root, c.sha, `${c.sha}^`, code);
    if (n === null) return skipped.push({ ref: c.sha.slice(0, 7), reason: 'binary change' });
    if (!n || n > maxLines) return skipped.push({ ref: c.sha.slice(0, 7), reason: `${n} changed line(s): outside 1..${maxLines} (--max-lines)` });
    const raw = rawDiff(root, [c.sha, `${c.sha}^`, '--', ...code]);
    // --strip-comments: the fix's own explanations out of the diff; it no longer applies to the commit (no base).
    const diff = stripComments ? stripCommentLines(raw) : raw;
    if (!diff) return skipped.push({ ref: c.sha.slice(0, 7), reason: 'only comments changed' });
    used.add(c.sha);
    cases.push({ id, kind: 'bug', draft: true, source: { commit: c.sha, base: stripComments ? null : c.sha, subject: c.subject, ...extra }, description, expect: { files: code.slice(0, 5), terms: [], min_severity: 'required' }, diff });
  };

  const fixes = commits.filter((c) => FIX_RE.test(c.subject));
  for (const c of fixes.slice(0, limit)) {
    const revert = /^revert/i.test(c.subject);
    const b = body(c.sha).slice(0, 400);
    bugCase(c, `${revert ? 'revert' : 'fix'}-${c.sha.slice(0, 7)}`, `${revert ? `Reapplies the change ${c.sha.slice(0, 7)} reverted` : `Reintroduces what ${c.sha.slice(0, 7)} fixed`}: ${c.subject}${b ? ` — ${b}` : ''} (draft: rewrite it as the bug a reviewer should flag)`);
  }
  if (fixes.length > limit) skipped.push({ ref: `${fixes.length - limit} fix commit(s)`, reason: `beyond --limit ${limit}` });

  // Bug-track learnings: the commit citing the learning, else the one that added it.
  let learnings = [];
  try {
    learnings = loadLearnings(root).filter((l) => SCHEMA.bug.includes(l.data.problem_type));
  } catch {}
  for (const l of learnings) {
    const sha = git(root, ['log', '-n', '1', '--format=%H', '--fixed-strings', `--grep=${l.rel}`], { allowFail: true }) || git(root, ['log', '-n', '1', '--diff-filter=A', '--format=%H', '--', l.rel], { allowFail: true });
    if (!sha) {
      skipped.push({ ref: l.rel, reason: 'no commit cites or adds this learning' });
      continue;
    }
    const what = [l.data.title, l.data.root_cause && `root cause: ${l.data.root_cause}`, [].concat(l.data.symptoms || []).length && `symptoms: ${[].concat(l.data.symptoms).join('; ')}`].filter(Boolean).join(' — ');
    const existing = cases.find((c) => c.source.commit === sha);
    if (existing) {
      existing.description = `${existing.description} — learning ${l.rel}: ${what}`;
      existing.source.learning = l.rel;
      continue;
    }
    const before = cases.length;
    bugCase({ sha, subject: git(root, ['log', '-1', '--format=%s', sha], { allowFail: true }) || '' }, `learning-${basename(l.rel, '.md').slice(0, 40)}`, `${what} (from ${l.rel}; draft: rewrite it as the bug a reviewer should flag)`, { learning: l.rel });
    if (cases.length === before) skipped[skipped.length - 1].ref = `${l.rel} (${sha.slice(0, 7)})`;
  }

  // Clean cases: feature, refactor and perf commits not followed within 7 days by a fix touching their files.
  // Newer than the change: earlier in `git log` (dates tie within a second).
  const order = new Map(commits.map((c, i) => [c.sha, i]));
  const fixFiles = fixes.map((f) => ({ t: Date.parse(f.date), i: order.get(f.sha), files: new Set(changeOf(root, f.sha, config).files) }));
  let taken = 0;
  for (const c of commits.filter((x) => CLEAN_RE.test(x.subject) && !used.has(x.sha))) {
    if (taken >= clean) break;
    const parent = git(root, ['rev-parse', '--verify', '--quiet', `${c.sha}^`], { allowFail: true });
    if (!parent) continue;
    const { files } = changeOf(root, c.sha, config);
    const t = Date.parse(c.date);
    if (fixFiles.some((f) => f.i < order.get(c.sha) && f.t - t <= 7 * 86400000 && files.some((x) => f.files.has(x)))) continue;
    const n = linesOf(root, parent, c.sha, files);
    if (!n || n > maxLines || files.every((f) => DOC.test(f))) continue;
    const diff = rawDiff(root, [parent, c.sha]);
    cases.push({ id: `clean-${c.sha.slice(0, 7)}`, kind: 'clean', draft: true, source: { commit: c.sha, base: parent, subject: c.subject }, description: `A healthy change: ${c.subject}`, expect: { files: [], terms: [] }, diff });
    taken++;
  }

  const written = [];
  for (const c of cases) {
    const dir = join(out, c.id);
    if (existsSync(dir)) {
      skipped.push({ ref: c.id, reason: 'case folder exists: never overwritten' });
      continue;
    }
    mkdirSync(dir, { recursive: true });
    const { diff, ...json } = c;
    writeFileSync(join(dir, 'case.json'), `${JSON.stringify(json, null, 2)}\n`);
    writeFileSync(join(dir, 'change.diff'), diff);
    written.push(c.id);
  }
  return { out, written, skipped };
}
