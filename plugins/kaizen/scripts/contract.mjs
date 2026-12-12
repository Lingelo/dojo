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

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, globToRegex, readState, writeState, PHASES } from './lib.mjs';
import { isSpecFile, specFiles } from './agentskills.mjs';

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

const CRITERIA = /^(success|acceptance)\s+criteria\b/i;

function specItems(lines) {
  const found = [];
  for (let i = 0; i < lines.length; i++) {
    const h = /^(#{1,6})\s+(.*)$/.exec(lines[i]);
    if (!h || !CRITERIA.test(h[2].replace(/[*_`]/g, '').trim())) continue;
    let j = i + 1;
    while (j < lines.length && !(/^(#{1,6})\s/.exec(lines[j]) && /^(#{1,6})\s/.exec(lines[j])[1].length <= h[1].length)) j++;
    found.push(...items(lines.slice(i + 1, j)));
    i = j - 1;
  }
  return found;
}

function taskItems(lines) {
  const found = [];
  let inBlock = false;
  let seen = false;
  for (const line of lines) {
    if (/^\s*\*\*[^*]+:\*\*/.test(line) || /^#{1,6}\s/.test(line)) {
      inBlock = /^\s*\*\*acceptance criteria[^*]*:\*\*/i.test(line);
      seen ||= inBlock;
      const inline = inBlock ? line.replace(/^\s*\*\*[^*]+:\*\*/, '').trim() : '';
      if (inline) found.push(...items([inline]));
      continue;
    }
    if (inBlock) found.push(...items([line]));
  }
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
    return found ? { kind, items: specItems(lines) } : null;
  }
  if (kind === 'tasks') {
    const found = taskItems(lines);
    return found ? { kind, items: found } : null;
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

// --- Bash: commands that write a file --------------------------------------------------------------

// Shell words and operators, quotes removed. Enough to find what a command writes, not a shell parser.
function tokenize(cmd) {
  const out = [];
  let cur = '';
  let has = false;
  let q = null;
  const push = () => {
    if (cur || has) out.push(cur);
    cur = '';
    has = false;
  };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (q) {
      if (c === q) q = null;
      else if (c === '\\' && q === '"' && i + 1 < cmd.length) cur += cmd[++i];
      else cur += c;
      continue;
    }
    if (c === '"' || c === "'") {
      q = c;
      has = true;
    } else if (c === '\\' && i + 1 < cmd.length) {
      cur += cmd[++i];
      has = true;
    } else if (c === ' ' || c === '\t') push();
    else if (['&&', '||', '>>', '<<'].includes(cmd.slice(i, i + 2))) {
      push();
      out.push({ op: cmd.slice(i, i + 2) });
      i++;
    } else if (';|&\n><'.includes(c)) {
      push();
      out.push({ op: c === '\n' ? ';' : c });
    } else {
      cur += c;
      has = true;
    }
  }
  push();
  return out;
}

// Simple commands: { words, redirects } split on ; && || | & and newlines. A here-document's body is
// skipped (its lines are data).
function commands(cmd) {
  const toks = tokenize(String(cmd || ''));
  const list = [];
  let cur = { words: [], redirects: [] };
  let heredoc = null;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (heredoc !== null) {
      if (typeof t === 'object' && t.op === ';' && toks[i + 1] === heredoc && (toks[i + 2] === undefined || (typeof toks[i + 2] === 'object' && toks[i + 2].op === ';'))) {
        heredoc = null;
        i++;
      }
      continue;
    }
    if (typeof t === 'string') cur.words.push(t);
    else if (t.op === '>' || t.op === '>>') {
      const next = toks[i + 1];
      if (typeof next === 'object' && next.op === '&') i += 2; // 2>&1
      else if (typeof next === 'string') {
        cur.redirects.push(next);
        i++;
      }
    } else if (t.op === '<<') {
      const next = toks[i + 1];
      if (typeof next === 'string') {
        heredoc = next.replace(/^-/, '');
        i++;
      }
    } else if (t.op === '<') i++;
    else {
      list.push(cur);
      cur = { words: [], redirects: [] };
    }
  }
  list.push(cur);
  return list.filter((c) => c.words.length || c.redirects.length);
}

const WRITE_CALL = /writeFile|appendFile|createWriteStream|rmSync|unlinkSync|renameSync|copyFileSync|open\([^)]*,\s*['"][wax+]|write_text|write_bytes|File\.write|\.unlink\(|os\.remove|shutil\.(move|copy)/;
const INTERPRETERS = /^(node|deno|bun|python3?|ruby|perl|php)$/;

// The files a Bash command writes (or removes) among those `isProtected` accepts: [{ path, how }].
export function bashWrites(command, isProtected) {
  const found = [];
  const add = (path, how) => {
    if (isProtected(posix(path))) found.push({ path, how });
  };
  for (const { words, redirects } of commands(command)) {
    for (const r of redirects) add(r, 'redirection');
    let k = 0;
    while (k < words.length && (/^\w+=/.test(words[k]) || ['sudo', 'env', 'command', 'xargs', 'time', 'nice'].includes(words[k]))) k++;
    const name = (words[k] || '').split('/').pop();
    const args = words.slice(k + 1);
    const bare = args.filter((a) => !a.startsWith('-'));
    if (name === 'tee' || ['rm', 'truncate', 'unlink', 'shred'].includes(name)) for (const a of bare) add(a, name);
    else if (['sed', 'perl', 'ruby'].includes(name) && args.some((a) => /^-[a-zA-Z]*i/.test(a) || a.startsWith('--in-place'))) for (const a of bare) add(a, `${name} -i`);
    else if (name === 'awk' && args.includes('inplace')) for (const a of bare) add(a, 'awk inplace');
    else if (name === 'mv') for (const a of bare) add(a, 'mv');
    else if (['cp', 'install', 'ln', 'rsync'].includes(name) && bare.length) add(bare[bare.length - 1], name);
    else if (name === 'dd') for (const a of args.filter((x) => x.startsWith('of='))) add(a.slice(3), 'dd');
    else if (name === 'git') {
      const sub = args.find((a) => !a.startsWith('-'));
      if (['checkout', 'restore', 'rm', 'mv'].includes(sub)) for (const a of bare.slice(bare.indexOf(sub) + 1)) add(a, `git ${sub}`);
    }
    if (INTERPRETERS.test(name)) {
      for (const code of args.filter((a) => WRITE_CALL.test(a))) {
        for (const m of code.matchAll(/[\w./-]+\.\w+/g)) add(m[0], `${name} inline script`);
      }
    }
  }
  return found;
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

// `session` '*' sets it for the repository.
export function setPhase(root, session, phase, by) {
  const state = readState(root, 'phase.json', {});
  const entry = { phase, by, at: new Date().toISOString() };
  if (session === '*') state.repo = entry;
  else if (session) {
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
// opened for the repository). Returns true when it was open.
export function freezeOnCodeEdit(root, session) {
  const state = readState(root, 'phase.json', null);
  if (!state) return false;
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
