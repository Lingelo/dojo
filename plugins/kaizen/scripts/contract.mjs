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

// A block label: **Label:**, **Label**:, or a heading. Its text, without the markup.
const LABEL = /^\s*(?:\*\*([^*]+?):?\*\*:?|#{1,6}\s+(.+?)\s*#*\s*$)/;

function taskItems(lines) {
  const found = [];
  let inBlock = false;
  let seen = false;
  for (const line of lines) {
    const label = LABEL.exec(line);
    if (label && (label[2] !== undefined || /^\s*\*\*[^*]+?(:\*\*|\*\*:)/.test(line))) {
      inBlock = /^acceptance criteria\b/i.test((label[1] ?? label[2]).replace(/[*_`:]/g, '').trim());
      seen ||= inBlock;
      const inline = inBlock && label[1] !== undefined ? line.slice(label[0].length).trim() : '';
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

// Here-documents out of the command line: each body (its lines are data — an apostrophe there opens no
// quote) is lifted out and replaced by a `\0H<n>` word after its `<<`, so the command it feeds can read it.
function liftHeredocs(cmd) {
  const bodies = [];
  const pending = [];
  let out = '';
  let q = null;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (q) {
      out += c;
      if (c === q) q = null;
      else if (c === '\\' && q === '"' && i + 1 < cmd.length) out += cmd[++i];
      continue;
    }
    if (c === '"' || c === "'") q = c;
    else if (c === '\\') {
      out += c + (cmd[i + 1] ?? '');
      i++;
      continue;
    } else if (cmd.startsWith('<<', i) && cmd[i + 2] !== '<') {
      const m = /^<<(-?)\s*(?:'([^']*)'|"([^"]*)"|\\?([^\s;&|<>()'"]+))/.exec(cmd.slice(i));
      if (m) {
        pending.push({ strip: m[1] === '-', delim: m[2] ?? m[3] ?? m[4] });
        out += `<< \0H${bodies.length + pending.length - 1} `;
        i += m[0].length - 1;
        continue;
      }
    } else if (c === '\n' && pending.length) {
      out += c;
      let j = i + 1;
      for (const h of pending) {
        const lines = [];
        while (j <= cmd.length) {
          const end = cmd.indexOf('\n', j) === -1 ? cmd.length : cmd.indexOf('\n', j);
          const line = cmd.slice(j, end);
          j = end + 1;
          if ((h.strip ? line.replace(/^\t+/, '') : line) === h.delim) break;
          lines.push(line);
        }
        bodies.push(lines.join('\n'));
      }
      pending.length = 0;
      i = j - 2; // back on the newline that ends the last delimiter line: a command separator
      continue;
    }
    out += c;
  }
  for (const _ of pending) bodies.push(''); // no body before the end: nothing to read
  return { line: out, bodies };
}

// The command line without its here-document bodies (secrets.mjs commitPlan reads it).
export const withoutHeredocs = (cmd) => liftHeredocs(String(cmd || '')).line.replace(/\0H\d+/g, 'EOF');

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
    else if (cmd.startsWith('>|', i)) {
      push();
      out.push({ op: '>' }); // clobber: a plain redirection
      i++;
    } else if (['&&', '||', '>>', '<<'].includes(cmd.slice(i, i + 2))) {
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

// Simple commands: { words, redirects, heredocs } split on ; && || | & and newlines. A here-document's
// body is not part of the command line: it is the input of the command it follows (`heredocs`).
export function shellCommands(cmd) {
  const { line, bodies } = liftHeredocs(String(cmd || ''));
  const toks = tokenize(line);
  const list = [];
  const fresh = () => ({ words: [], redirects: [], heredocs: [] });
  let cur = fresh();
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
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
      const m = typeof next === 'string' ? /^\0H(\d+)$/.exec(next) : null;
      if (m) cur.heredocs.push(bodies[Number(m[1])] ?? '');
      if (typeof next === 'string') i++;
    } else if (t.op === '<') i++;
    else {
      list.push(cur);
      cur = fresh();
    }
  }
  list.push(cur);
  return list.filter((c) => c.words.length || c.redirects.length);
}

const WRITE_CALL = /writeFile|appendFile|createWriteStream|rmSync|unlinkSync|renameSync|copyFileSync|cpSync|truncateSync|open\([^)]*,\s*['"][rwab]*[wax+]|write_text|write_bytes|File\.write|\.unlink\(|os\.remove|os\.rename|os\.replace|shutil\.(move|copy)|file_put_contents|unlink\(|rename\(/;
const INTERPRETERS = /^(node|deno|bun|python[\d.]*|ruby|perl|php)$/;
const SHELLS = /^(sh|bash|zsh|dash|ksh|ash)$/;
const PREFIX = ['sudo', 'env', 'command', 'xargs', 'time', 'nice', 'nohup', 'exec'];

// The command a word list runs (prefixes and VAR=value skipped): { name, args }.
function invocation(words) {
  let k = 0;
  while (k < words.length && (/^\w+=/.test(words[k]) || PREFIX.includes(words[k]))) k++;
  return { name: (words[k] || '').split('/').pop(), args: words.slice(k + 1) };
}

// git [-C dir] [-c k=v] [--git-dir …] <sub> args → { sub, args } or null.
export function gitCall(words) {
  const { name, args } = invocation(words);
  if (name !== 'git') return null;
  let j = 0;
  while (j < args.length && args[j].startsWith('-')) j += /^(-C|-c|--git-dir|--work-tree|--namespace|--exec-path)$/.test(args[j]) ? 2 : 1;
  return j < args.length ? { sub: args[j], args: args.slice(j + 1) } : null;
}

// What one simple command (shellCommands) writes or removes among the files `isProtected` accepts:
// [{ path, how }]. Shells (`bash -c`, `bash <<EOF`, eval) are read inside, interpreters' inline and
// here-document scripts are searched for a write call and the paths they name.
export function commandWrites({ words, redirects, heredocs = [] }, isProtected, depth = 0) {
  const found = [];
  const add = (path, how) => {
    if (path && isProtected(posix(path))) found.push({ path, how });
  };
  const inner = (script) => {
    if (depth < 4) found.push(...bashWrites(script, isProtected, depth + 1));
  };
  for (const r of redirects) add(r, 'redirection');
  const { name, args } = invocation(words);
  const bare = args.filter((a) => !a.startsWith('-'));
  if (name === 'tee' || ['rm', 'truncate', 'unlink', 'shred'].includes(name)) for (const a of bare) add(a, name);
  else if (name === 'sed' && args.some((a) => /^-[a-zA-Z]*i/.test(a) || a.startsWith('--in-place'))) for (const a of bare) add(a, 'sed -i');
  else if (['perl', 'ruby'].includes(name) && args.some((a) => /^-(?![MmIexXEW])[a-zA-Z]*i/.test(a))) for (const a of bare) add(a, `${name} -i`);
  else if (name === 'awk' && args.includes('inplace')) for (const a of bare) add(a, 'awk inplace');
  else if (name === 'mv') for (const a of bare) add(a, 'mv');
  else if (['cp', 'install', 'ln', 'rsync'].includes(name) && bare.length) add(bare[bare.length - 1], name);
  else if (name === 'dd') for (const a of args.filter((x) => x.startsWith('of='))) add(a.slice(3), 'dd');
  else if (name === 'git') {
    const call = gitCall(words);
    if (call && ['checkout', 'restore', 'rm', 'mv', 'apply', 'am'].includes(call.sub)) for (const a of call.args.filter((x) => !x.startsWith('-'))) add(a, `git ${call.sub}`);
  } else if (SHELLS.test(name)) {
    const c = args.findIndex((a) => /^-[a-zA-Z]*c$/.test(a));
    if (c >= 0 && args[c + 1] !== undefined) inner(args[c + 1]);
    else if (!bare.length) for (const h of heredocs) inner(h); // the script comes on stdin
  } else if (name === 'eval') inner(args.join(' '));
  if (INTERPRETERS.test(name)) {
    for (const code of [...args, ...heredocs].filter((a) => WRITE_CALL.test(a))) {
      for (const m of code.matchAll(/[\w./-]+\.\w+/g)) add(m[0], `${name} script`);
    }
  }
  return found;
}

// The files a Bash command writes (or removes) among those `isProtected` accepts: [{ path, how }].
export function bashWrites(command, isProtected, depth = 0) {
  return shellCommands(command).flatMap((c) => commandWrites(c, isProtected, depth));
}

// Does a Bash command run what only the user or the hooks may (review-gate.mjs refuses it)? A gate hook
// called by hand, `contract open`, or an inline / here-document script calling the state writers. Read
// command by command: a commit message or a grep naming them is not a call. A script file that imports
// them is not seen (the "script in between" limit).
const WRITERS = /\b(setPhase|writeState|gateOffer|freezeOnCodeEdit)\b/;
export function callsGateState(command, depth = 0) {
  for (const c of shellCommands(command)) {
    const { name, args } = invocation(c.words);
    if ((SHELLS.test(name) || name === 'eval') && depth < 4) {
      const k = args.findIndex((a) => /^-[a-zA-Z]*c$/.test(a));
      const inner = name === 'eval' ? [args.join(' ')] : k >= 0 && args[k + 1] !== undefined ? [args[k + 1]] : c.heredocs;
      if (inner.some((s) => callsGateState(s, depth + 1))) return true;
      continue;
    }
    if (!/^(node|deno|bun)$/.test(name)) continue;
    if (args.some((a) => /(^|[\\/])(contract|weakening)-gate\.mjs$/.test(a))) return true;
    const i = args.indexOf('contract');
    if (i >= 0 && args[i + 1] === 'open') return true;
    const code = [...args.filter((a, j) => j > 0 && /^(-e|-p|--eval|--print|eval)$/.test(args[j - 1])), ...c.heredocs];
    if (code.some((s) => WRITERS.test(s))) return true;
  }
  return false;
}

// --- Kaizen's own configuration: loosening a gate is the user's call ----------------------------------

export const CONFIG_FILES = ['.kaizen/config.json', '.kaizen/config.local.json'];

// What going from configuration `a` to `b` (both merged: lib.mjs mergeConfig) loosens: ['key: was → now'].
// Tightening (a gate on, a path frozen, a check added) and keys that are no gate are free.
export function configLoosening(a, b) {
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
  lower('gate.max_blocks', a.gate?.max_blocks, b.gate?.max_blocks);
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
  for (const [k, v] of Object.entries(a.verify || {})) {
    const w = (b.verify || {})[k];
    if (v && JSON.stringify(v) !== JSON.stringify(w)) out.push(`verify.${k}: ${JSON.stringify(v)} → ${JSON.stringify(w ?? null)}`);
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
