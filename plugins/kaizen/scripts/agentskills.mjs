// Kaizen — reads the files agent-skills (Addy Osmani, embedded in agent-skills/) writes in a repository, so
// that Kaizen's engine can enforce them without asking the agent to run anything:
//   SPEC.md or docs/SPEC.md   spec-driven-development: sections, boundaries (Always / Ask first / Never)
//   SPEC-<change>.md          its delta specs (0.6.16), one per follow-up change: title, `Status:` line
//   tasks/plan.md             planning-and-task-breakdown: the plan, and its `Source spec:` line (0.6.16)
//   tasks/todo.md             the tasks: number, title, acceptance, verification, dependencies, files, scope
//   CONSTRAINTS.md            constraint-driven-development: floor, enforced rows, measured, exceptions
// The capability map and module specs under spec/ (0.6.17) are planning files too (isSpecFile, specFiles),
// not read. Read-only and tolerant: a missing file or section is an absent field, never an error — his
// templates evolve. Used by `doctor` (5.2) and the gates (5.3).

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, posix } from 'node:path';

// agent-skills' spec files, repository-relative: SPEC.md (also docs/SPEC.md, or a package's), and at the
// root — where agent-skills writes and reads them — a delta SPEC-<change>.md and Markdown under spec/. Only
// Markdown: spec/ also holds RSpec tests, which are code.
export const isSpecFile = (rel) => /^((.*\/)?SPEC\.md|SPEC-[^/]+\.md|spec\/.+\.md)$/.test(String(rel).split('\\').join('/'));

const entries = (root, dir) => {
  try {
    return readdirSync(join(root, dir), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  } catch {
    return [];
  }
};
// The delta specs: SPEC-<change>.md at the root, one directory read.
const deltaFiles = (root) => entries(root, '.').filter((e) => e.isFile() && /^SPEC-.+\.md$/.test(e.name)).map((e) => e.name);

// The spec files present in `root`, in reading order: the spec, the delta specs, then spec/ (walked: for
// metrics, not for the hooks — a Ruby project's spec/ can be large).
export function specFiles(root) {
  const under = (dir) => entries(root, dir).flatMap((e) => (e.isDirectory() ? under(`${dir}/${e.name}`) : e.name.endsWith('.md') ? [`${dir}/${e.name}`] : []));
  return [...['SPEC.md', 'docs/SPEC.md'].filter((f) => existsSync(join(root, f))), ...deltaFiles(root), ...under('spec')];
}

const read = (root, rel) => {
  const p = join(root, rel);
  return existsSync(p) ? readFileSync(p, 'utf8').replace(/\r\n?/g, '\n') : null;
};

// `## Heading` → its body, up to the next heading of the same or a higher level.
function sections(text, level = 2) {
  const out = [];
  const re = new RegExp(`^${'#'.repeat(level)} (.+)$`, 'gm');
  const heads = [...text.matchAll(re)];
  heads.forEach((m, i) => out.push({ title: m[1].trim(), body: text.slice(m.index + m[0].length, heads[i + 1]?.index ?? text.length) }));
  return out;
}
const bullets = (body) => [...body.matchAll(/^\s*[-*]\s+(?!\[[ xX]\])(.+)$/gm)].map((m) => m[1].trim());
const boxes = (body) => [...body.matchAll(/^\s*[-*]\s+\[([ xX])\]\s+(.+)$/gm)].map((m) => ({ checked: m[1] !== ' ', text: m[2].trim() }));
const unquote = (s) => s.trim().replace(/^`(.*)`$/, '$1').trim();

// Markdown table → rows of cells (header and separator dropped).
function table(body) {
  const lines = body.split('\n').filter((l) => /^\s*\|/.test(l));
  if (lines.length < 2) return [];
  const header = lines[0].split('|').slice(1, -1).map((c) => c.trim().toLowerCase());
  return lines.slice(2).map((l) => {
    const cells = l.split('|').slice(1, -1).map((c) => c.trim());
    return Object.fromEntries(header.map((h, i) => [h, cells[i] ?? '']));
  });
}
// A labelled block of a task: `**Label:** inline` and/or the lines under it, up to the next label.
function field(body, label) {
  const m = new RegExp(`^\\*\\*${label}[^*]*:\\*\\*(.*)$`, 'im').exec(body);
  if (!m) return null;
  const rest = body.slice(m.index + m[0].length);
  const end = rest.search(/^\*\*[^*]+:\*\*/m);
  return { inline: m[1].trim(), block: end < 0 ? rest : rest.slice(0, end) };
}

function readSpec(root) {
  for (const rel of ['SPEC.md', 'docs/SPEC.md']) {
    const text = read(root, rel);
    if (text === null) continue;
    const secs = sections(text);
    const boundaries = { always: [], ask: [], never: [] };
    const b = secs.find((s) => /^boundaries$/i.test(s.title));
    for (const item of b ? bullets(b.body) : []) {
      const m = /^\**(Always|Ask first|Never)(?: do)?:?\**:?\s*(.+)$/i.exec(item);
      if (m) boundaries[{ always: 'always', 'ask first': 'ask', never: 'never' }[m[1].toLowerCase()]].push(m[2].trim());
    }
    const title = /^# (?:Spec:\s*)?(.+)$/m.exec(text)?.[1].trim() || null;
    return { path: rel, title, sections: secs.map((s) => s.title), boundaries };
  }
  return null;
}

// `Label: value` as a line of agent-skills' templates may carry it — `Label: x`, `**Label:** x`,
// `**Label**: x`, after a `- ` or `> ` — never a sentence that only starts with the word.
const labelled = (text, label) => new RegExp(`^[ \\t]*(?:[-*>][ \\t]*)?\\**${label}(?::\\**|\\**:)[ \\t]*(.+?)[ \\t]*$`, 'im').exec(text)?.[1] ?? null;

// Delta specs at the root, as agent-skills' /build auto picks them: one whose `Status:` is not
// `implemented` is active (no Status line: active, as /build reads it). The Status line is the header's,
// before the first `## ` section: a "Current Behavior" section may quote another one.
function readDeltas(root, at = (rel) => read(root, rel), names = deltaFiles(root)) {
  return names.map((path) => {
    const text = at(path) || '';
    const raw = labelled(text.split(/^## /m)[0], 'Status');
    const status = raw ? unquote(raw).toLowerCase() || null : null;
    const title = /^# (?:Spec(?: Delta)?:\s*)?(.+)$/m.exec(text)?.[1].trim() || null;
    return { path, title, status, active: (status || '').split(/\s+/)[0].replace(/[^\w-]/g, '') !== 'implemented' };
  });
}

// The plan, and the spec it was generated from (`Source spec: <path>`, agent-skills 0.6.16; null before),
// repository-relative: a Markdown link or a `../` path is relative to tasks/, anything after the path is
// a note.
function readPlan(root, at = (rel) => read(root, rel)) {
  const text = at('tasks/plan.md');
  if (text === null) return null;
  const raw = labelled(text, 'Source spec');
  if (!raw) return { path: 'tasks/plan.md', source: null };
  const link = /^\[[^\]]*\]\(\s*<?([^)\s>]+)>?[^)]*\)/.exec(raw.trim());
  const target = (link ? link[1] : unquote(raw).split(/\s+/)[0]).split('\\').join('/');
  const source = posix.normalize(link || target.startsWith('../') ? `tasks/${target}` : target);
  return { path: 'tasks/plan.md', source: source === '.' || source.startsWith('../') ? null : source };
}

function readTasks(root) {
  const text = read(root, 'tasks/todo.md');
  if (text === null) return { tasks: null, checkpoints: null };
  const list = [];
  const checkpoints = [];
  for (const s of sections(text)) {
    const task = /^Task\s+(\d+)\s*:\s*(.+)$/i.exec(s.title);
    const cp = /^Checkpoint\s*:?\s*(.*)$/i.exec(s.title);
    if (task) {
      const acceptance = boxes(field(s.body, 'Acceptance criteria')?.block || '');
      const verification = boxes(field(s.body, 'Verification')?.block || '').map((v) => ({
        ...v,
        command: /`([^`]+)`/.exec(v.text)?.[1] || null,
      }));
      const deps = field(s.body, 'Dependencies')?.inline || '';
      const files = field(s.body, 'Files likely touched');
      list.push({
        n: Number(task[1]),
        title: task[2].trim(),
        done: acceptance.length > 0 && acceptance.every((a) => a.checked),
        acceptance,
        verification,
        depends: /none/i.test(deps) ? [] : [...deps.matchAll(/\d+/g)].map((m) => Number(m[0])),
        files: files ? bullets(files.block).map(unquote).map((f) => f.replace(/\s+\(.*\)$/, '')) : [],
        scope: (field(s.body, 'Estimated scope')?.inline || '').split(/[\s:|]/)[0] || null,
      });
    } else if (cp) {
      const items = boxes(s.body);
      checkpoints.push({ title: cp[1].trim(), done: items.length > 0 && items.every((i) => i.checked) });
    }
  }
  return { tasks: { path: 'tasks/todo.md', list, next: list.find((t) => !t.done) || null }, checkpoints };
}

function readConstraints(root) {
  const text = read(root, 'CONSTRAINTS.md');
  if (text === null) return null;
  const secs = sections(text);
  const sec = (re) => secs.find((s) => re.test(s.title))?.body || '';
  const commandOf = (cell) => /`([^`]+)`/.exec(cell)?.[1] || null;
  return {
    path: 'CONSTRAINTS.md',
    floor: bullets(sec(/^floor/i)),
    enforced: table(sec(/^enforced/i)).map((r) => ({ dimension: r.dimension, rule: r.rule, command: commandOf(r['checked by'] || ''), stage: r['runs at'] })),
    measured: table(sec(/^measured/i)).map((r) => ({ metric: r.metric, today: r.today, direction: r.direction })),
    exceptions: table(sec(/^exceptions/i)).map((r) => ({ id: r.id, rule: unquote(r.rule || ''), path: unquote(r.path || ''), owner: r.owner, expires: r.expires })),
  };
}

// --- The spec in effect and its risk tier (1.6.0) -----------------------------------------------------

// The spec the work is graded on: the active delta spec the plan was generated from, else the only active
// delta spec, else SPEC.md / docs/SPEC.md. Shared by evidence, status, the push gate, criteria and metrics.
export function specInEffect(as) {
  const active = (as.deltas || []).filter((d) => d.active);
  const fromPlan = active.find((d) => d.path === as.plan?.source);
  if (fromPlan) return fromPlan.path;
  if (active.length === 1) return active[0].path;
  return as.spec?.path || null;
}

// How much human reading a change needs (Anthropic, "The path to an AI-native SDLC", December 2026):
// exploration → the result; routine → the test results and the remarks; critical → every step.
export const TIERS = ['exploration', 'routine', 'critical'];
export const tierRank = (t) => TIERS.indexOf(t);

// The tier a spec's text declares: its header's `Risk:` line (before the first `## `, as `Status:`; bold,
// quoted, or a YAML frontmatter's `risk:`), first word, any case. { declared, invalid }: a value that is no
// tier is kept as written in `invalid`, never mapped to one.
export function readRisk(text) {
  if (text === null || text === undefined) return { declared: null, invalid: null };
  const raw = labelled(String(text).replace(/\r\n?/g, '\n').split(/^## /m)[0], 'Risk');
  if (!raw) return { declared: null, invalid: null };
  const value = unquote(raw).replace(/[*_`"']/g, '').trim();
  const word = (value.split(/\s+/)[0] || '').toLowerCase().replace(/[^a-z-]/g, '');
  return TIERS.includes(word) ? { declared: word, invalid: null } : { declared: null, invalid: value };
}

// The tier in effect: the spec in effect's own line (a delta spec states its own: no inheritance), else
// `risk.default` (routine when it is no tier). An invalid line is applied as critical by the gates: fail
// closed; `evidence` reports it as null. { tier, declared, invalid, spec, default }.
export function riskOf(root, config, as = readAgentSkills(root), at = (rel) => read(root, rel)) {
  const spec = specInEffect(as);
  const def = TIERS.includes(config?.risk?.default) ? config.risk.default : 'routine';
  const r = spec ? readRisk(at(spec)) : { declared: null, invalid: null };
  return { tier: r.invalid ? 'critical' : r.declared || def, declared: r.declared, invalid: r.invalid, spec, default: def };
}

// The same on any side of a change (a commit, the index): `at(rel)` → text or null, `names` the root's
// files. No-weakening compares the tier in effect before and after.
export function riskAt(at, names, config) {
  const spec = ['SPEC.md', 'docs/SPEC.md'].find((p) => at(p) !== null);
  const deltas = readDeltas(null, at, names.filter((n) => /^SPEC-.+\.md$/.test(n)).sort());
  return riskOf(null, config, { spec: spec && { path: spec }, plan: readPlan(null, at) || undefined, deltas }, at);
}

// The files among `files` that `risk.hints` (case-insensitive regular expressions on repository-relative
// paths) point at: a warning when the tier is not critical, never a reclassification. Planning files (the
// specs, tasks/) are the change's description, not its code. An invalid expression is skipped.
export function hintedFiles(files, hints = []) {
  const res = (Array.isArray(hints) ? hints : []).flatMap((h) => {
    try {
      return [new RegExp(String(h), 'i')];
    } catch {
      return [];
    }
  });
  return files.map((f) => String(f).split('\\').join('/')).filter((f) => !isSpecFile(f) && !/^tasks\//.test(f) && res.some((re) => re.test(f)));
}

// Everything agent-skills wrote in `root`; fields absent when their file is.
export function readAgentSkills(root) {
  const out = {};
  const spec = readSpec(root);
  if (spec) out.spec = spec;
  const deltas = readDeltas(root);
  if (deltas.length) out.deltas = deltas;
  const plan = readPlan(root);
  if (plan) out.plan = plan;
  const { tasks, checkpoints } = readTasks(root);
  if (tasks) Object.assign(out, { tasks, checkpoints });
  const constraints = readConstraints(root);
  if (constraints) out.constraints = constraints;
  return out;
}
