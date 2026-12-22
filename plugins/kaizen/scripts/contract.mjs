// Kaizen — the frozen contract: what the agent is graded on, read from agent-skills' own files, and the
// phase in which it may change. Pure functions, but for the phase (state file). Used by contract-gate.mjs
// (PreToolUse), post-edit.mjs (a code edit freezes it again), doctor and the CLI.
//
//   SPEC.md, docs/SPEC.md, SPEC-<change>.md, spec/**/*.md   bullets of a "Success Criteria" or
//                                                          "Acceptance Criteria" section
//   tasks/**/*.md                                          items of each **Acceptance criteria:** block
//   CONSTRAINTS.md                                         every line but the Measured section and the
//                                                          "Last reviewed" line (the ratchet updates them)
//   contract.frozen globs                                  the whole file
//
// Checkbox state never counts (agent-skills' /build ticks the boxes). In a spec or a task list, adding a
// criterion raises the bar and is free; removing or rewording one is a change. In CONSTRAINTS.md and a
// frozen file, any change is one: a new Exceptions row lowers the bar.
//
// Since 1.6.0 a criterion may carry its proof on an indented line below it (`  verify: \`cmd\``): it is
// not part of the criterion's text (rewording rules unchanged), but removing or changing it is a change and
// adding one is free. A spec's `Risk:` tier is part of its contract too: any change of the tier in effect
// (raised, lowered, an invalid value) is one; writing the default tier out is not.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, globToRegex, readState, writeState, PHASES } from './lib.mjs';
import { TIERS, isSpecFile, readRisk, specFiles, tierRank } from './agentskills.mjs';

const posix = (p) => String(p).split('\\').join('/').replace(/^\.\//, '');

// The kind of contract a repository-relative file carries, or null.
export function contractKind(rel, config) {
  const f = posix(rel);
  if ((config?.contract?.frozen || []).some((g) => globToRegex(g).test(f))) return 'frozen';
  if (f === 'CONSTRAINTS.md') return 'constraints';
  if (isSpecFile(f)) return 'spec';
  if (/^tasks\/.+\.md$/.test(f)) return 'tasks';
  return null;
}

// One criterion, as compared: no list marker, no checkbox, no table padding, single spaces.
const norm = (s) =>
  s
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')
    .replace(/^\[[ xX]\]\s*/, '')
    .replace(/\s*\|\s*/g, '|')
    .replace(/\s+/g, ' ')
    .trim();

// Lines → items: a list item and its indented continuation lines are one item; other lines are items of
// their own. Blank lines are dropped.
function items(lines) {
  const out = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    const continuation = /^\s{2,}\S/.test(line) && !/^\s*(?:[-*+]|\d+[.)])\s/.test(line);
    if (continuation && out.length) out[out.length - 1] += ` ${line.trim()}`;
    else out.push(line);
  }
  return out.map(norm).filter(Boolean);
}

// Criteria (a spec's, a task list's): as items(), but the `verify:` line right under a criterion — indented,
// not a list item, the command in single backticks (1.6.0) — is taken out of its text: { text, verify }.
// A second `verify:` line under the same criterion is text.
export const VERIFY_LINE = /^\s{2,}verify:\s*`([^`]+)`\s*$/i;
function criteriaOf(lines, task = null) {
  const out = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    const v = VERIFY_LINE.exec(line);
    const last = out[out.length - 1];
    if (v && last && last.verify === null) {
      last.verify = v[1].trim();
      continue;
    }
    const continuation = /^\s{2,}\S/.test(line) && !/^\s*(?:[-*+]|\d+[.)])\s/.test(line);
    if (continuation && last) last.raw += ` ${line.trim()}`;
    else out.push({ raw: line, verify: null, task });
  }
  return out.map((e) => ({ text: norm(e.raw), verify: e.verify, task: e.task })).filter((e) => e.text);
}

const CRITERIA = /^(success|acceptance)\s+criteria\b/i;

function specItems(lines) {
  const found = [];
  for (let i = 0; i < lines.length; i++) {
    const h = /^(#{1,6})\s+(.*)$/.exec(lines[i]);
    if (!h || !CRITERIA.test(h[2].replace(/[*_`]/g, '').trim())) continue;
    let j = i + 1;
    while (j < lines.length && !(/^(#{1,6})\s/.exec(lines[j]) && /^(#{1,6})\s/.exec(lines[j])[1].length <= h[1].length)) j++;
    found.push(...criteriaOf(lines.slice(i + 1, j)));
    i = j - 1;
  }
  return found;
}

// A block label: **Label:**, **Label**:, or a heading. Its text, without the markup.
const LABEL = /^\s*(?:\*\*([^*]+?):?\*\*:?|#{1,6}\s+(.+?)\s*#*\s*$)/;

// The acceptance criteria of a task list, each with its task's number (`## Task 6: …`, null outside one).
function taskItems(lines) {
  const block = [];
  const found = [];
  let inBlock = false;
  let seen = false;
  let task = null;
  const flush = () => found.push(...criteriaOf(block.splice(0), task));
  for (const line of lines) {
    const label = LABEL.exec(line);
    if (label && (label[2] !== undefined || /^\s*\*\*[^*]+?(:\*\*|\*\*:)/.test(line))) {
      flush();
      if (label[2] !== undefined) {
        const n = /^Task\s+(\d+)\b/i.exec(label[2].replace(/[*_`]/g, '').trim());
        if (n) task = Number(n[1]);
        else if (/^#{1,2}\s/.test(line)) task = null;
      }
      inBlock = /^acceptance criteria\b/i.test((label[1] ?? label[2]).replace(/[*_`:]/g, '').trim());
      seen ||= inBlock;
      const inline = inBlock && label[1] !== undefined ? line.slice(label[0].length).trim() : '';
      if (inline) block.push(inline);
      continue;
    }
    if (inBlock) block.push(line);
  }
  flush();
  return seen ? found : null;
}

function constraintItems(lines) {
  const kept = [];
  let measured = false;
  for (const line of lines) {
    const h = /^#{1,6}\s+(.*)$/.exec(line);
    if (h) measured = /^measured/i.test(h[1].trim());
    if (measured || /^\s*last reviewed\b/i.test(line)) continue;
    kept.push(line);
  }
  return items(kept);
}

// What is frozen in `text` for `rel`: { kind, items } — null when the file carries no contract (not a
// contract file, no text, no criteria section yet).
export function contractOf(rel, text, config) {
  const kind = contractKind(rel, config);
  if (!kind || text === null || text === undefined) return null;
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  if (kind === 'spec') {
    const found = lines.some((l) => /^#{1,6}\s/.test(l) && CRITERIA.test(l.replace(/^#+\s*/, '').replace(/[*_`]/g, '').trim()));
    // The tier is part of a spec's contract (1.6.0): the one it declares, else risk.default — so stating the
    // default changes nothing, and an invalid value is a value of its own.
    const r = readRisk(text);
    const risk = r.declared || (r.invalid !== null ? `invalid: ${r.invalid}` : TIERS.includes(config?.risk?.default) ? config.risk.default : 'routine');
    if (!found && !r.declared && r.invalid === null) return null;
    const checks = found ? specItems(lines) : [];
    return { kind, items: checks.map((c) => c.text), checks, risk };
  }
  if (kind === 'tasks') {
    const checks = taskItems(lines);
    return checks ? { kind, items: checks.map((c) => c.text), checks } : null;
  }
  if (kind === 'constraints') return { kind, items: constraintItems(lines) };
  return { kind, items: items(lines) };
}

// Multiset difference a − b.
function minus(a, b) {
  const left = new Map();
  for (const x of b) left.set(x, (left.get(x) || 0) + 1);
  const out = [];
  for (const x of a) {
    if (left.get(x)) left.set(x, left.get(x) - 1);
    else out.push(x);
  }
  return out;
}

// Does going from `before` to `after` change the contract of `rel`? null when not, else
// { kind, removed, added } (the criteria that disappear or appear).
export function contractChange(rel, before, after, config) {
  const was = contractOf(rel, before, config);
  if (!was) return null;
  const now = contractOf(rel, after, config) || { kind: was.kind, items: [] };
  const removed = minus(was.items, now.items);
  const added = minus(now.items, was.items);
  // A criterion's `verify` removed or changed (1.6.0); one added raises the bar and is free. A criterion
  // gone is already in `removed`.
  const pool = [...(now.checks || [])];
  for (const c of was.checks || []) {
    const i = pool.findIndex((n) => n.text === c.text);
    if (i < 0) continue;
    const [n] = pool.splice(i, 1);
    if (c.verify && n.verify !== c.verify) {
      removed.push(`${c.text} — verify: \`${c.verify}\``);
      if (n.verify) added.push(`${n.text} — verify: \`${n.verify}\``);
    }
  }
  // A spec's tier changed while building, raised or lowered: the contract changes (lowering is also a
  // weakening, weakening.mjs risk_lowered). A spec whose contract disappears falls back to the default.
  if (was.kind === 'spec') {
    const after = now.risk ?? (TIERS.includes(config?.risk?.default) ? config.risk.default : 'routine');
    if (was.risk !== after) {
      removed.push(`Risk: ${was.risk}`);
      added.push(`Risk: ${after}`);
    }
  }
  const strict = was.kind === 'constraints' || was.kind === 'frozen';
  if (!removed.length && !(strict && added.length)) return null;
  return { kind: was.kind, removed, added };
}

// The file as the tool would leave it; null when the edit cannot apply (the tool fails by itself). The
// file's line endings are read as LF, as Claude Code matches them.
export function applyEdit(before, toolName, toolInput = {}) {
  const text = before === null || before === undefined ? null : String(before).replace(/\r\n?/g, '\n');
  if (toolName === 'Write') return String(toolInput.content ?? '');
  const one = (t, e) => {
    const from = String(e.old_string ?? '').replace(/\r\n?/g, '\n');
    const to = String(e.new_string ?? '').replace(/\r\n?/g, '\n');
    if (t === null) return from === '' ? to : null;
    if (from === '' || !t.includes(from)) return null;
    return e.replace_all ? t.split(from).join(to) : t.replace(from, () => to);
  };
  if (toolName === 'Edit') return one(text, toolInput);
  if (toolName === 'MultiEdit') {
    let t = text;
    for (const e of toolInput.edits || []) {
      t = one(t, e);
      if (t === null) return null;
    }
    return t;
  }
  return null;
}

// --- Bash: commands that write a file — shell.mjs, shared with the other gates ---------------------

export { bashWrites, callsGateState, commandWrites, gitCall, shellCommands, withoutHeredocs } from './shell.mjs';

// --- Kaizen's own configuration: loosening a gate is the user's call ----------------------------------

export const CONFIG_FILES = ['.kaizen/config.json', '.kaizen/config.local.json'];

// What going from configuration `a` to `b` (both merged: lib.mjs mergeConfig) loosens: ['key: was → now'].
// Tightening (a gate on, a path frozen, a check added, a budget raised) and keys that are no gate are
// free. `commands(config)` gives the checks the quality gate will really run — detected ones included
// (lib.mjs verifyCommands); without it, only `verify` as written is compared.
export function configLoosening(a, b, commands = (c) => c.verify || {}) {
  const out = [];
  const on = (path, x, y) => {
    if (x !== false && y === false) out.push(`${path}: ${JSON.stringify(x ?? true)} → false`);
  };
  const lower = (path, x, y) => {
    if (typeof x === 'number' && (typeof y !== 'number' || y < x)) out.push(`${path}: ${x} → ${JSON.stringify(y ?? null)}`);
  };
  const higher = (path, x, y) => {
    if (typeof x === 'number' && (typeof y !== 'number' || y > x)) out.push(`${path}: ${x} → ${JSON.stringify(y ?? null)}`);
  };
  const list = (v) => (Array.isArray(v) ? v.map(String) : []);
  const dropped = (path, x, y) => {
    const gone = list(x).filter((g) => !list(y).includes(g));
    if (gone.length) out.push(`${path}: ${gone.map((g) => JSON.stringify(g)).join(', ')} removed`);
  };
  const added = (path, x, y) => {
    const more = list(y).filter((g) => !list(x).includes(g));
    if (more.length) out.push(`${path}: ${more.map((g) => JSON.stringify(g)).join(', ')} added`);
  };
  on('gate.enabled', a.gate?.enabled, b.gate?.enabled);
  for (const k of ['max_blocks', 'timeout_seconds', 'budget_seconds', 'max_age_hours']) lower(`gate.${k}`, a.gate?.[k], b.gate?.[k]);
  // A targeted command replaces the full one on the files edited: any new or changed one is a new check.
  for (const [k, v] of Object.entries(b.gate?.targeted || {})) {
    const was = (a.gate?.targeted || {})[k];
    if (JSON.stringify(v) !== JSON.stringify(was)) out.push(`gate.targeted.${k}: ${JSON.stringify(was ?? null)} → ${JSON.stringify(v)}`);
  }
  on('review.require_before_push', a.review?.require_before_push, b.review?.require_before_push);
  higher('review.max_unreviewed_lines', a.review?.max_unreviewed_lines, b.review?.max_unreviewed_lines);
  on('secrets.scan', a.secrets?.scan, b.secrets?.scan);
  added('secrets.ignore', a.secrets?.ignore, b.secrets?.ignore);
  on('contract.enabled', a.contract?.enabled, b.contract?.enabled);
  dropped('contract.frozen', a.contract?.frozen, b.contract?.frozen);
  on('weakening.enabled', a.weakening?.enabled, b.weakening?.enabled);
  dropped('weakening.tests', a.weakening?.tests, b.weakening?.tests);
  dropped('weakening.ci', a.weakening?.ci, b.weakening?.ci);
  added('weakening.ignore', a.weakening?.ignore, b.weakening?.ignore);
  // Risk tiers (1.6.0): a lower default, a larger exploration ceiling, a hint gone.
  const tierOf = (t) => (TIERS.includes(t) ? t : 'routine');
  if (tierRank(tierOf(b.risk?.default)) < tierRank(tierOf(a.risk?.default))) out.push(`risk.default: ${JSON.stringify(a.risk?.default ?? null)} → ${JSON.stringify(b.risk?.default ?? null)}`);
  higher('risk.exploration_factor', a.risk?.exploration_factor, b.risk?.exploration_factor);
  dropped('risk.hints', a.risk?.hints, b.risk?.hints);
  // The gates read their records (reviews, push offers) from the state folder: another folder could hold a
  // forged review, so any move is a loosening.
  if ((a.state?.dir ?? null) !== (b.state?.dir ?? null)) out.push(`state.dir: ${JSON.stringify(a.state?.dir ?? null)} → ${JSON.stringify(b.state?.dir ?? null)}`);
  const [was, now] = [commands(a), commands(b)];
  for (const [k, v] of Object.entries(was)) {
    const w = now[k];
    if (v && JSON.stringify(v) !== JSON.stringify(w)) out.push(`verify.${k}: ${JSON.stringify(v)} → ${JSON.stringify(w || null)}`);
  }
  return out;
}

// --- The phase: when the contract may change -------------------------------------------------------

// The commands that write the contract open it; the build, test and review ones freeze it. Others
// (/kaizen:ideate, a skill of Kaizen's own…) leave it as it is.
const OPEN = ['spec', 'plan', 'constraints'];
export function phaseForCommand(commandName) {
  const m = /^\/?(kaizen|agent-skills):([a-z0-9-]+)$/.exec(String(commandName || '').trim());
  if (!m) return null;
  if (OPEN.includes(m[2])) return 'open';
  if ([...PHASES.build, ...PHASES.review].includes(m[2])) return 'frozen';
  return null;
}

const KEEP = 20;
// { phase: 'open' | 'frozen', by, at } — the session's, unless the user opened it for the repository
// from a terminal (`node $K contract open`). Frozen when nothing says otherwise.
export function phaseOf(root, session) {
  const state = readState(root, 'phase.json', {});
  if (state.repo?.phase === 'open') return { ...state.repo, scope: 'repository' };
  const s = session ? state.sessions?.[session] : null;
  return s ? { ...s, scope: 'session' } : { phase: 'frozen', by: 'default', scope: 'session' };
}

// `session` '*' sets it for the repository. A session freezing it (a build typed, a code edited) also
// freezes an opening made for the repository: the build has started.
export function setPhase(root, session, phase, by) {
  const state = readState(root, 'phase.json', {});
  const entry = { phase, by, at: new Date().toISOString() };
  if (session === '*') state.repo = entry;
  else if (session) {
    if (phase === 'frozen' && state.repo?.phase === 'open') state.repo = { ...entry, by: `${by} (session ${session})` };
    const sessions = { ...(state.sessions || {}), [session]: entry };
    state.sessions = Object.fromEntries(Object.entries(sessions).sort((a, b) => String(b[1].at).localeCompare(String(a[1].at))).slice(0, KEEP));
  }
  writeState(root, 'phase.json', state);
  return entry;
}

// What is frozen in the repository right now, for `kaizen contract status` and doctor:
// { enabled, repository: phase opened from a terminal or null, sessions, files: [{ file, kind, criteria }] }.
export function contractStatus(root, config) {
  const candidates = new Set([...specFiles(root), 'CONSTRAINTS.md']);
  const tracked = (git(root, ['-c', 'core.quotePath=false', 'ls-files'], { allowFail: true }) || '').split('\n').filter(Boolean);
  for (const f of tracked) if (/^tasks\/.+\.md$/.test(f) || contractKind(f, config) === 'frozen') candidates.add(f);
  const files = [];
  for (const rel of candidates) {
    let text = null;
    try {
      text = readFileSync(join(root, rel), 'utf8');
    } catch {}
    const c = contractOf(rel, text, config);
    if (c) files.push({ file: rel, kind: c.kind, criteria: c.items.length });
  }
  const state = readState(root, 'phase.json', {});
  return {
    enabled: config.contract.enabled !== false,
    repository: state.repo?.phase === 'open' ? state.repo : null,
    sessions_open: Object.entries(state.sessions || {}).filter(([, s]) => s.phase === 'open').map(([id, s]) => ({ session: id, ...s })),
    files: files.sort((a, b) => a.file.localeCompare(b.file)),
  };
}

// A code file edited: the build has started, the contract freezes again (the session's, and the one
// opened for the repository). Not during /kaizen:constraints: it installs the tools that enforce the bar
// (scripts, CI, configuration) while it writes CONSTRAINTS.md. Returns true when it was open.
export function freezeOnCodeEdit(root, session) {
  const state = readState(root, 'phase.json', null);
  if (!state) return false;
  if (session && state.sessions?.[session]?.phase === 'open' && /:constraints$/.test(state.sessions[session].by || '')) return false;
  let changed = false;
  if (state.repo?.phase === 'open') {
    setPhase(root, '*', 'frozen', 'code edited');
    changed = true;
  }
  if (session && state.sessions?.[session]?.phase === 'open') {
    setPhase(root, session, 'frozen', 'code edited');
    changed = true;
  }
  return changed;
}
