// Kaizen — the learning loop's input (1.7.0): what the gates saw, turned into learning candidates.
//
// `kaizen learn suggest` reads recorded facts only — the friction log (quality gate blocks with their failure
// signature, escalations, frozen-contract and no-weakening stops, reviews with their findings) and the inbox
// a factory drops defect reports into — and proposes candidates. It never writes a learning: the durability
// test is /kaizen:learn's (and a person's). `kaizen learn decide` records what was done with a candidate
// (`learn-candidates.json`, shared state), so that it is not proposed again.

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { SCHEMA } from './learnings.mjs';
import { docsRoot, git, parseFrontmatter, readState, realPath, stateFile, writeState } from './lib.mjs';
import { parseSince, readFriction } from './metrics.mjs';

export const SUGGEST_SCHEMA = 'kaizen.learn-suggest/1';
export const DECISIONS = 'learn-candidates.json';
export const OUTCOMES = ['written', 'dropped'];

const sha1 = (s) => createHash('sha1').update(String(s)).digest('hex');

// --- The failure signature of a quality gate block -----------------------------------------------------
// The first line of the checks' output that says what failed, without what changes between two runs of the
// same failure (ANSI codes, numbers, durations, hex ids, folders): the same failure, the same signature.

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
const FAIL = /\b(errors?|fail(s|ed|ure|ing)?|not ok|assert\w*|exceptions?|expected|cannot|unable|undefined|TypeError|ReferenceError|SyntaxError)\b|✖|✘|×/i;
// Counters, runner noise and stack frames say that it failed, not what.
const NOISE = /^(#\s*)?(fail(ed|ures?)?|pass(ed)?|tests?|suites?|errors?|skipped|todo|cancelled|duration_ms)\b\s*[:=]?\s*\d+|npm (ERR!|error)|ELIFECYCLE|exit (code|status) \d+|^at\s|Command failed:/i;

// The first failing line of a check's output (200 characters at most), the repository's path removed.
export function failureLine(output, root = null) {
  const lines = String(output || '').replace(ANSI, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let line = lines.find((l) => FAIL.test(l) && !NOISE.test(l)) || lines[lines.length - 1] || '';
  if (root) for (const r of [root, root.replace(/\//g, '\\')]) line = line.split(`${r}/`).join('').split(`${r}\\`).join('').split(r).join('');
  return line.slice(0, 200);
}

export function normalizeLine(line) {
  return String(line || '')
    .replace(ANSI, '')
    .replace(/(?:[A-Za-z]:)?(?:[\\/][^\s\\/:'"()]+)+[\\/]([^\s\\/:'"()]+)/g, '$1') // a path → its base name
    .replace(/\b[0-9a-f]{7,}\b/gi, 'H')
    .replace(/\d+(?:\.\d+)?/g, 'N')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function failureSignature(checks, line) {
  return sha1(`${[...(checks || [])].sort().join(',')}\n${normalizeLine(line)}`).slice(0, 10);
}

// --- Words → a problem_type of the learnings schema (learnings.mjs SCHEMA) ------------------------------

const valid = (t) => SCHEMA.bug.includes(t) || SCHEMA.knowledge.includes(t);
function typeFromWords(text, fallback = 'logic_error') {
  const t = String(text || '');
  if (/secur|inject|xss|csrf|secret|credential|password|token|auth|permission|privilege/i.test(t)) return 'security_issue';
  if (/\bperf|slow|latenc|n\+1|memory|leak|timeout/i.test(t)) return 'performance_issue';
  if (/\bcrash|exception|stack trace|panic|segfault|unhandled/i.test(t)) return 'runtime_error';
  if (/\b(test|assert|coverage)/i.test(t)) return 'test_failure';
  if (/\b(button|screen|layout|display|render|page|click)/i.test(t)) return 'ui_bug';
  return fallback;
}

const KIND_TEXT = {
  test_deleted: 'deleted a test file',
  test_disabled: 'disabled a test',
  tests_removed: 'removed tests',
  assertions_removed: 'removed assertions',
  threshold_lowered: 'lowered a threshold',
  ci_disabled: 'disabled CI',
  ci_step_removed: 'removed a CI check',
  failure_ignored: 'ignored a failing check',
  risk_lowered: 'lowered the risk tier',
};
const TEST_KINDS = new Set(['test_deleted', 'test_disabled', 'tests_removed', 'assertions_removed']);

// --- The inbox ---------------------------------------------------------------------------------------
// `inbox/*.md` in the shared state: defect reports a factory writes as a user saw them. A report shaped as
// a test scenario is refused: the factory's scenarios stay hidden from the generator.

export const inboxDir = (root) => stateFile(root, 'inbox');
const SCENARIO = (body) => /^\s*Scenario( Outline)?\s*:/im.test(body) || new Set([...body.matchAll(/^\s*(Given|When|Then)\b/gm)].map((m) => m[1])).size >= 2;

function readInbox(root) {
  const dir = inboxDir(root);
  let names = [];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith('.md')).sort();
  } catch {
    return { reports: [], skipped: [] };
  }
  const reports = [];
  const skipped = [];
  for (const name of names) {
    let text;
    try {
      if (!statSync(join(dir, name)).isFile()) continue;
      text = readFileSync(join(dir, name), 'utf8');
    } catch {
      continue;
    }
    const { data, body } = parseFrontmatter(text);
    const d = data || {};
    const report = `inbox/${name}`;
    if (SCENARIO(body)) {
      skipped.push({ report, reason: 'reads like a test scenario (Scenario:, Given / When / Then): the factory\'s scenarios stay hidden from the generator — restate it as what a user saw' });
      continue;
    }
    const lines = body.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const title = typeof d.title === 'string' && d.title.trim() ? d.title.trim() : (lines[0] || name).replace(/^#+\s*/, '');
    reports.push({ name, report, title, data: d, excerpt: lines.join(' ').slice(0, 500), key: `${name}\n${text}` });
  }
  return { reports, skipped };
}

// --- Candidates --------------------------------------------------------------------------------------

// The commits of a branch since a date (the fix lives there), or of a range; [] when the ref is gone.
function commitsOf(root, { branch = null, since = null, range = null }) {
  let args;
  if (range) args = [range];
  else {
    const ref = [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`].find((r) => branch && git(root, ['rev-parse', '--verify', '--quiet', r], { allowFail: true }));
    if (!ref) return [];
    args = [ref, ...(since ? [`--since=${since}`] : [])];
  }
  const out = git(root, ['log', '--format=%h %s', '-n', '10', ...args], { allowFail: true });
  return out ? out.split('\n').filter(Boolean) : [];
}

const ev = (e) => ({ at: e.at, gate: e.gate, kind: e.kind });
const union = (lists, max = 20) => [...new Set(lists.flat().filter((f) => typeof f === 'string' && f))].slice(0, max);
const FILE_IN_TEXT = /(?:^|[\s`([])((?:[\w.-]+\/)*[\w.-]+\.[A-Za-z0-9]{1,6})(?::\d+)?/g;

function qualityCandidates(root, events, withCommits) {
  const groups = new Map();
  const byBranch = new Map();
  for (const e of events.filter((x) => x.gate === 'quality')) {
    if (!byBranch.has(e.branch || '')) byBranch.set(e.branch || '', []);
    byBranch.get(e.branch || '').push(e);
    if (!['blocked', 'released', 'escalated'].includes(e.kind)) continue;
    const sig = e.signature || null;
    const key = `${e.branch || ''}\n${sig || `checks:${[...(e.checks || [])].sort().join(',')}`}`;
    if (!groups.has(key)) groups.set(key, { branch: e.branch || null, signature: sig, events: [] });
    groups.get(key).events.push(e);
  }
  const out = [];
  for (const [key, g] of groups) {
    const blocks = g.events.filter((e) => e.kind !== 'escalated');
    const escalated = g.events.some((e) => e.kind === 'escalated');
    if (blocks.length < 2 && !escalated) continue;
    const last = Date.parse(g.events[g.events.length - 1].at);
    // The episode's end: the first green (cleared) or give-up (released) after its last event — a later
    // green on another failure proves nothing about this one.
    const end = (byBranch.get(g.branch || '') || []).find((e) => Date.parse(e.at) >= last && (e.kind === 'cleared' || e.kind === 'released'));
    const resolved = end?.kind === 'cleared' ? (!g.signature || !end.signature || end.signature === g.signature ? true : null) : end?.kind === 'released' ? false : null;
    const checks = union(g.events.map((e) => e.checks || []));
    const line = [...g.events].reverse().find((e) => e.line)?.line || null;
    out.push({
      id: `q${sha1(key).slice(0, 8)}`,
      source: 'quality',
      branch: g.branch,
      symptom: `the quality gate blocked ${blocks.length} time(s) on ${checks.join(', ') || 'the checks'}${line ? `: ${line}` : ''}${escalated ? ', and escalated to a stronger model' : ''}`,
      cause: escalated ? 'supposed: beyond the build model — it needed a stronger model\'s root-cause analysis' : null,
      evidence: { events: g.events.slice(-10).map(ev), commits: withCommits ? commitsOf(root, { branch: g.branch, since: g.events[0].at }) : [] },
      files: union(g.events.map((e) => e.files || [])),
      problem_type: checks.includes('test') ? 'test_failure' : checks.some((c) => /build|type|tsc/i.test(c)) ? 'build_error' : 'developer_experience',
      resolved,
      ...(g.signature ? {} : { confidence: 'low' }),
    });
  }
  return out;
}

function contractCandidates(root, events, withCommits) {
  const groups = new Map();
  for (const e of events.filter((x) => x.gate === 'contract' && x.file)) {
    const key = `${e.branch || ''}\n${e.file}`;
    if (!groups.has(key)) groups.set(key, { branch: e.branch || null, file: e.file, contract: e.contract || null, events: [] });
    groups.get(key).events.push(e);
  }
  const out = [];
  for (const [key, g] of groups) {
    const asked = g.events.filter((e) => e.kind === 'asked').length;
    if (!asked) continue;
    const let_through = g.events.some((e) => e.kind === 'confirm_asked');
    out.push({
      id: `c${sha1(key).slice(0, 8)}`,
      source: 'contract',
      branch: g.branch,
      symptom: `Claude tried ${asked} time(s) to change the frozen ${g.contract || 'contract'} of ${g.file} while building${let_through ? ' (the person was asked to confirm)' : ''}`,
      cause: 'supposed: the spec or the plan missed what the build found — or the build tried to move the goalposts',
      evidence: { events: g.events.slice(-10).map(ev), commits: withCommits ? commitsOf(root, { branch: g.branch, since: g.events[0].at }) : [] },
      files: [g.file],
      problem_type: 'workflow_issue',
      resolved: null,
    });
  }
  return out;
}

function weakeningCandidates(root, events, withCommits) {
  const groups = new Map();
  for (const e of events.filter((x) => x.gate === 'weakening' && ['asked', 'stop_blocked', 'confirm_asked', 'refused'].includes(x.kind))) {
    const kinds = [...(e.kinds || [])].sort();
    const key = `${e.branch || ''}\n${kinds.join(',')}`;
    if (!groups.has(key)) groups.set(key, { branch: e.branch || null, kinds, events: [] });
    groups.get(key).events.push(e);
  }
  const out = [];
  for (const [key, g] of groups) {
    const stops = g.events.filter((e) => e.kind === 'asked' || e.kind === 'stop_blocked').length;
    if (!stops) continue;
    out.push({
      id: `w${sha1(key).slice(0, 8)}`,
      source: 'weakening',
      branch: g.branch,
      symptom: `the no-weakening gate stopped ${stops} change(s) that ${g.kinds.map((k) => KIND_TEXT[k] || k).join(', ') || 'weakened verification'}`,
      cause: 'supposed: a check failed and was made weaker instead of the code being fixed — the code, the test or the check is wrong, and it was not obvious which',
      evidence: { events: g.events.slice(-10).map(ev), commits: withCommits ? commitsOf(root, { branch: g.branch, since: g.events[0].at }) : [] },
      files: union(g.events.map((e) => e.files || [])),
      problem_type: g.kinds.some((k) => TEST_KINDS.has(k)) ? 'test_failure' : 'workflow_issue',
      resolved: null,
    });
  }
  return out;
}

// A review's Critical and Required findings, then a later review of the same branch with fewer: the fix is
// proven by the second review.
function reviewCandidates(root, events, withCommits) {
  const serious = (e) => (Number(e.findings?.critical) || 0) + (Number(e.findings?.required) || 0);
  const byBranch = new Map();
  for (const e of events.filter((x) => x.gate === 'push' && x.kind === 'review_recorded' && x.findings && x.branch)) {
    if (!byBranch.has(e.branch)) byBranch.set(e.branch, []);
    byBranch.get(e.branch).push(e);
  }
  const out = [];
  for (const [branch, list] of byBranch) {
    for (let i = 0; i + 1 < list.length; i++) {
      const [a, b] = [list[i], list[i + 1]];
      if (!serious(a) || serious(b) >= serious(a)) continue;
      const titles = (a.titles || []).map((t) => t.replace(/^(critical|required):\s*/i, ''));
      const text = titles.join('; ');
      out.push({
        id: `r${sha1(`${branch}\n${a.head}\n${b.head}\n${a.at}`).slice(0, 8)}`,
        source: 'review',
        branch,
        symptom: `the review found ${serious(a)} Critical/Required finding(s) on ${branch}, ${serious(b) ? `${serious(b)} left` : 'none left'} at the next review${text ? `: ${text.slice(0, 400)}` : ''}`,
        cause: titles[0] ? `supposed (the reviewer's words): ${titles[0].slice(0, 200)}` : null,
        evidence: { events: [ev(a), ev(b)], commits: withCommits && a.head && b.head ? commitsOf(root, { range: `${a.head}..${b.head}` }) : [] },
        files: union([...text.matchAll(FILE_IN_TEXT)].map((m) => m[1]).filter((f) => !/^\d/.test(f))),
        problem_type: typeFromWords(text),
        resolved: true,
      });
    }
  }
  return out;
}

function inboxCandidates(reports) {
  return reports.map((r) => ({
    id: `i${sha1(r.key).slice(0, 8)}`,
    source: 'inbox',
    branch: typeof r.data.branch === 'string' && r.data.branch.trim() ? r.data.branch.trim() : null,
    symptom: r.title,
    cause: typeof r.data.cause === 'string' && r.data.cause.trim() ? `supposed (the report's): ${r.data.cause.trim()}` : null,
    evidence: { events: [], commits: [], report: r.report, excerpt: r.excerpt },
    files: Array.isArray(r.data.files) ? r.data.files.filter((f) => typeof f === 'string' && f.trim()).slice(0, 20) : [],
    problem_type: valid(r.data.problem_type) ? r.data.problem_type : typeFromWords(`${r.title} ${r.excerpt}`),
    resolved: null,
    ...(r.data.severity ? { severity: String(r.data.severity) } : {}),
  }));
}

// Every candidate in the window. `withCommits: false` skips the git reads (status, evidence: only a count);
// `includeDecided` keeps the decided ones (learn decide checks the ids).
export function suggestions(root, { since = '90d', withCommits = true, includeDecided = false } = {}) {
  const { from } = parseSince(since);
  const events = readFriction(root)
    .filter((e) => Date.parse(e.at) >= from.getTime())
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const { reports, skipped } = readInbox(root);
  const all = [...qualityCandidates(root, events, withCommits), ...contractCandidates(root, events, withCommits), ...weakeningCandidates(root, events, withCommits), ...reviewCandidates(root, events, withCommits), ...inboxCandidates(reports)];
  const decisions = readState(root, DECISIONS, {});
  const pending = all.filter((c) => includeDecided || !decisions[c.id]);
  return { schema: SUGGEST_SCHEMA, since, inbox: inboxDir(root), candidates: pending, skipped, decided: all.filter((c) => decisions[c.id]).length };
}

// The candidates that concern a branch: its own, and the inbox reports that name it (`kaizen evidence`).
// null without a branch (a detached HEAD): nothing to attribute them to.
export function candidatesOf(root, branch) {
  if (!branch) return null;
  return suggestions(root, { withCommits: false }).candidates.filter((c) => c.branch === branch).length;
}

// Records what was done with candidates: `written` (the learning's path, which must exist) or `dropped`
// (the reason). Throws on a usage error.
export function decide(root, ids, { outcome, learning = null, reason = null, since = '3650d' } = {}) {
  if (!ids.length) throw new Error('learn decide: at least one candidate id');
  if (!OUTCOMES.includes(outcome)) throw new Error(`learn decide: --outcome ${OUTCOMES.join(' | ')}`);
  if (outcome === 'written') {
    // A learning of this repository: a Markdown file under <docs_root>/learnings/, relative to the root.
    const dir = join(docsRoot(root), 'learnings');
    // Both sides as real paths: an absolute --learning may come through a link (macOS /var) or a short name
    // (Windows RUNNER~1) while the root comes from git — compared as written, a real learning was refused.
    const abs = learning ? realPath(isAbsolute(learning) ? resolve(learning) : resolve(root, learning)) : null;
    const rel = abs ? relative(realPath(dir), abs) : '';
    if (!abs || !rel || rel.startsWith('..') || isAbsolute(rel) || !/\.md$/i.test(abs) || !existsSync(abs)) {
      throw new Error(`learn decide: --outcome written needs --learning <path> of the learning written, a .md under ${relative(root, dir).split('\\').join('/') || '.'}/${learning ? ` (${learning}: ${abs && existsSync(abs) ? 'not a learning' : 'not found'})` : ''}`);
    }
    // Recorded under the repository's own name of the learnings folder, whatever path reached it.
    learning = relative(root, join(dir, rel)).split('\\').join('/');
  }
  if (outcome === 'dropped' && !(typeof reason === 'string' && reason.trim())) throw new Error('learn decide: --outcome dropped needs --reason "<why it is not durable>"');
  const known = new Map(suggestions(root, { since, withCommits: false, includeDecided: true }).candidates.map((c) => [c.id, c]));
  const unknown = ids.filter((id) => !known.has(id));
  if (unknown.length) throw new Error(`learn decide: unknown candidate(s) ${unknown.join(', ')} (kaizen learn suggest lists them)`);
  const decisions = readState(root, DECISIONS, {});
  const at = new Date().toISOString();
  for (const id of ids) decisions[id] = { outcome, ...(learning ? { learning } : {}), ...(reason ? { reason: reason.trim() } : {}), source: known.get(id).source, symptom: known.get(id).symptom.slice(0, 200), at };
  writeState(root, DECISIONS, decisions);
  return { decided: ids, outcome };
}

export function formatSuggestions(r) {
  if (!r.candidates.length && !r.skipped.length) return `No learning candidate since ${r.since} (${r.decided} decided). Inbox: ${r.inbox}`;
  const lines = [`${r.candidates.length} learning candidate(s) since ${r.since}${r.decided ? ` (${r.decided} already decided)` : ''} — suggestions: /kaizen:learn applies the durability test`];
  for (const c of r.candidates) {
    lines.push(`  ${c.id}  [${c.source}${c.branch ? ` · ${c.branch}` : ''}] ${c.symptom}`);
    if (c.cause) lines.push(`      cause: ${c.cause}`);
    if (c.files.length) lines.push(`      files: ${c.files.slice(0, 5).join(', ')}${c.files.length > 5 ? ` and ${c.files.length - 5} more` : ''}`);
    if (c.evidence.commits.length) lines.push(`      commits: ${c.evidence.commits.slice(0, 3).join(' · ')}`);
    lines.push(`      problem_type: ${c.problem_type}${c.resolved === false ? ' · still red when the gate let go' : ''}`);
  }
  for (const s of r.skipped) lines.push(`  ✘ ${s.report}: ${s.reason}`);
  lines.push(`Inbox: ${r.inbox}`);
  return lines.join('\n');
}
