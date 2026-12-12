// Kaizen — reading a Bash command the way the gates need it: its simple commands, what each one writes,
// what a `git commit` in it will record. Not a shell parser: enough to see the common ways a command
// writes a file, and to fail closed (read more, not less) when the text is unusual. Shared by
// contract-gate.mjs (writes to the contract and the configuration), weakening-gate.mjs (the commit and
// what the same command changes first), secret-gate.mjs (secrets.mjs commitPlan) and review-gate.mjs
// (calls of the gates' private state).

import { resolve } from 'node:path';

const posix = (p) => String(p).split('\\').join('/').replace(/^\.\//, '');

// The gates' first filters (run on every Bash command, before any parsing): the command flattened as the
// reader reads its words — quotes, `$` (of `$'…'`) and backslashes dropped, line continuations joined —
// so a filter is never stricter than the reader: `Git commit`, `git com''mit`, `git \⏎ commit` all pass
// it. Linear, and tested apart: a test anchored on both ends of `[\s\S]*` would not be.
export const flatCommand = (command) => String(command || '').replace(/\\\n|['"\\$]/g, '');
// Might this command commit? (secret-gate, weakening-gate) — git found whatever its case: macOS and
// Windows run `Git`, and isGit reads it so.
export const mayCommit = (command) => {
  const flat = flatCommand(command);
  return /git/i.test(flat) && /commit/i.test(flat);
};

// The reading budget. A gate arms it before reading a command (armReadBudget): past it, the reader
// throws an UnreadableCommand error (code KAIZEN_UNREADABLE) that the gate turns into a block — a command
// that takes too long to read is never let through unchecked, as a hook killed by its timeout would be.
// Not armed (tests, the CLI), the reader has no budget. KAIZEN_READ_BUDGET_MS can only lower it (tests).
export const READ_BUDGET_MS = 3000;
let deadline = Infinity;
let budget = Infinity;
let ticks = 0;
export class UnreadableCommand extends Error {
  constructor(ms) {
    super(`the command could not be read within ${ms} ms`);
    this.code = 'KAIZEN_UNREADABLE';
    this.budget = ms;
  }
}
export function armReadBudget(ms = READ_BUDGET_MS) {
  const lower = Number(process.env.KAIZEN_READ_BUDGET_MS);
  budget = lower > 0 ? Math.min(ms, lower) : ms;
  deadline = Number.isFinite(budget) ? Date.now() + budget : Infinity;
}
// Called in every loop of the reader; the clock is read once every 256 steps.
function tick() {
  if ((++ticks & 255) === 0 && Date.now() > deadline) throw new UnreadableCommand(budget);
}

// Here-documents out of the command line: each body (its lines are data — an apostrophe there opens no
// quote) is lifted out and replaced by a `\0H<n>` word after its `<<`, so the command it feeds can read
// it. `<<<` (a here-string) and `<<` inside `((…))` are not here-documents. A here-document whose
// delimiter line never comes is not lifted: its lines stay commands (closed, not open). Comments go.
// A `$(…)` or backticks inside double quotes are commands again — Claude Code's own commit form,
// `git commit -m "$(cat <<'EOF' … EOF)"`, has its message lifted out like any here-document. A
// here-document's body starts after the end of the line at its own level: `cat <<EOF; x="$(⏎…⏎)"⏎body`
// reads the substitution's lines as commands, `body` as the body.
// `case` and `esac` inside a `$(…)`: a pattern's `)` (`a)`) closes nothing. Read as reserved words in
// command position only — after `;`, `&`, `|`, `(` (not an array's `=(`) or a newline (`solid`: the last
// character that is not a blank; an escaped one is a word); after another keyword (`then case`,
// `do case`) they are not seen, and a pattern's `)` closes the substitution as before. A `case` still
// open at the end (a word taken for one: `[[ x =~ (case) ]]`) makes the reader read again without
// following cases: never less than before it followed them.
const SEPARATORS = ';&|(\n';
// Does a line end with an escaping backslash (an odd number of them)?
function continued(line) {
  let k = line.length;
  while (k > 0 && line[k - 1] === '\\') k--;
  return (line.length - k) % 2 === 1;
}
function keywordAt(cmd, i, word, solid) {
  if (!SEPARATORS.includes(solid) || !cmd.startsWith(word, i) || !/[\s;&|()]/.test(cmd[i - 1] ?? ' ') || /[\w-]/.test(cmd[i + word.length] ?? '')) return false;
  if (solid !== '(') return true;
  let k = i - 1;
  while (k > 0 && (cmd[k] === ' ' || cmd[k] === '\t')) k--;
  return cmd[k - 1] !== '='; // `a=(case b)`: an array
}

function liftHeredocs(cmd, followCases = true) {
  const bodies = [];
  const pending = []; // { strip, delim, n (its body's index), level (the stack depth of its `<<`) }
  let out = '';
  // The last character written, and the last one that is not a blank, kept apart: reading `out`'s own
  // last character would flatten the string V8 builds by concatenation, at every `#` — quadratic on a
  // line of thousands of them.
  let last = '';
  let solid = '\n';
  const put = (s) => {
    out += s;
    if (!s) return;
    last = s[s.length - 1];
    const t = s.replace(/[ \t]+$/, '');
    if (t) solid = t[t.length - 1];
  };
  // Where we are: [] the command line; '"', "'" or "$'" a quote; { depth, cases } a `$(…)` (its own
  // unquoted parentheses counted; `cases`, the depth of each `case` open in it); '`' backticks opened
  // inside double quotes.
  const stack = [];
  let arith = 0;
  for (let i = 0; i < cmd.length; i++) {
    tick();
    const c = cmd[i];
    const top = stack[stack.length - 1];
    if (top === "'") {
      put(c);
      if (c === "'") stack.pop();
      continue;
    }
    if (top === "$'") {
      put(c);
      if (c === '\\' && i + 1 < cmd.length) put(cmd[++i]);
      else if (c === "'") stack.pop();
      continue;
    }
    if (top === '"') {
      put(c);
      if (c === '"') stack.pop();
      else if (c === '\\' && i + 1 < cmd.length) put(cmd[++i]);
      else if (c === '`') stack.push('`');
      else if (c === '$' && cmd[i + 1] === '(' && cmd[i + 2] !== '(') {
        put('(');
        i++;
        stack.push({ depth: 0, cases: [] });
      }
      continue;
    }
    if (top === '`' && c === '`') {
      put(c);
      stack.pop();
      continue;
    }
    if (followCases && typeof top === 'object') {
      const word = ['case', 'esac'].find((w) => keywordAt(cmd, i, w, solid));
      if (word) {
        if (word === 'case') top.cases.push(top.depth);
        else top.cases.pop();
        put(word);
        i += word.length - 1;
        continue;
      }
    }
    if (typeof top === 'object' && c === ')' && !(arith && cmd.startsWith('))', i))) {
      put(c);
      if (top.cases.length && top.cases[top.cases.length - 1] === top.depth) continue; // a case pattern's end
      if (top.depth-- === 0) stack.pop();
      continue;
    }
    if (typeof top === 'object' && c === '(' && cmd[i + 1] !== '(') top.depth++;
    if (c === '$' && (cmd[i + 1] === "'" || (cmd[i + 1] === '(' && cmd[i + 2] !== '('))) {
      stack.push(cmd[i + 1] === "'" ? "$'" : { depth: 0, cases: [] });
      put(c + cmd[++i]);
      continue;
    }
    if (c === '"' || c === "'") stack.push(c);
    else if (c === '\\') {
      // A line continuation is removed, as bash does: `git \⏎ commit` is `git commit`.
      if (cmd[i + 1] !== '\n') {
        put(c + (cmd[i + 1] ?? ''));
        solid = 'w'; // `\|`, `\;`: a word, not a separator
      }
      i++;
      continue;
    } else if (c === '#' && (last === '' || /[\s;&|()]/.test(last))) {
      while (i + 1 < cmd.length && cmd[i + 1] !== '\n') i++; // a comment, to the end of the line
      continue;
    } else if (cmd.startsWith('((', i)) {
      arith++;
      put('((');
      i++;
      continue;
    } else if (arith && cmd.startsWith('))', i)) {
      arith--;
      put('))');
      i++;
      continue;
    } else if (cmd.startsWith('<<<', i)) {
      put('<<<');
      i += 2;
      continue;
    } else if (!arith && cmd.startsWith('<<', i)) {
      const m = /^<<(-?)\s*(?:'([^']*)'|"([^"]*)"|\\?([^\s;&|<>()'"]+))/.exec(cmd.slice(i));
      if (m) {
        // `quoted`: 'EOF', "EOF" or \EOF — its body's lines are taken as they are (no line continuation).
        const quoted = m[2] !== undefined || m[3] !== undefined || m[0].includes('\\');
        pending.push({ strip: m[1] === '-', delim: m[2] ?? m[3] ?? m[4], quoted, n: bodies.length, level: stack.length });
        put(`<< \0H${bodies.length} `);
        bodies.push(''); // no body before the end: nothing to read
        i += m[0].length - 1;
        continue;
      }
    } else if (c === '\n' && pending.some((h) => h.level >= stack.length)) {
      // The end of a line at the here-documents' level (or outside it): their bodies follow, in order.
      const ready = pending.filter((h) => h.level >= stack.length);
      pending.splice(0, pending.length, ...pending.filter((h) => h.level < stack.length));
      put(c);
      let j = i + 1;
      let open = false;
      for (const h of ready) {
        if (open) continue;
        const start = j;
        const lines = [];
        let found = false;
        while (j < cmd.length) {
          tick();
          const nl = cmd.indexOf('\n', j);
          const end = nl === -1 ? cmd.length : nl;
          let line = cmd.slice(j, end);
          j = end + 1;
          // An unquoted delimiter: bash joins a line ending in an odd number of backslashes to the next
          // before comparing it (`EO\⏎F` is `EOF`); a quoted one takes every line as it is.
          if (!h.quoted && nl !== -1 && continued(line)) {
            const parts = [line.slice(0, -1)];
            for (;;) {
              tick();
              const next = cmd.indexOf('\n', j);
              const stop = next === -1 ? cmd.length : next;
              const segment = cmd.slice(j, stop);
              j = stop + 1;
              if (next !== -1 && continued(segment)) parts.push(segment.slice(0, -1));
              else {
                parts.push(segment);
                break;
              }
            }
            line = parts.join('');
          }
          if ((h.strip ? line.replace(/^\t+/, '') : line) === h.delim) {
            found = true;
            break;
          }
          lines.push(line);
        }
        if (!found) {
          j = start; // no delimiter: the lines stay on the command line
          open = true;
          continue;
        }
        bodies[h.n] = lines.join('\n');
      }
      i = j - 2; // back on the newline that ends the last delimiter line: a command separator
      continue;
    }
    put(c);
  }
  // A case never closed: a word taken for one (see keywordAt) — read again as before cases were followed.
  if (followCases && stack.some((f) => typeof f === 'object' && f.cases.length)) return liftHeredocs(cmd, false);
  return { line: out, bodies };
}

// The command line without its here-document bodies.
export const withoutHeredocs = (cmd) => liftHeredocs(String(cmd || '')).line.replace(/\0H\d+/g, 'EOF');

// Where a command substitution opened at i ends: the `)` closing `$(` (quotes inside skipped) or the
// next unescaped backtick. -1 when it never closes.
// `reading.cases`: follow `case … esac` (keywordAt). A scan that ran to the end with a case still open is
// read again without, and so is every later substitution of the same command: each scan to the end
// happens once (linear).
function substitutionEnd(cmd, i, reading = { cases: true }) {
  if (cmd[i] === '`') {
    for (let j = i + 1; j < cmd.length; j++) {
      tick();
      if (cmd[j] === '\\') j++;
      else if (cmd[j] === '`') return j;
    }
    return -1;
  }
  let depth = 0;
  let q = null;
  const cases = []; // the depth of each `case` open (keywordAt)
  let solid = '\n'; // the last character outside quotes that is not a blank (a quoted word: 'w')
  for (let j = i + 1; j < cmd.length; j++) {
    tick();
    const c = cmd[j];
    if (q) {
      if (c === q[q.length - 1]) q = null;
      else if (c === '\\' && q !== "'") j++;
      continue;
    }
    const word = reading.cases && depth > 0 && ['case', 'esac'].find((w) => keywordAt(cmd, j, w, solid));
    if (word) {
      if (word === 'case') cases.push(depth);
      else cases.pop();
      j += word.length - 1;
      solid = 'w';
      continue;
    }
    if (c !== ' ' && c !== '\t') solid = c === '"' || c === "'" || c === '$' || c === '\\' ? 'w' : c;
    if (c === '$' && cmd[j + 1] === "'") q = cmd.slice(j, ++j + 1); // $'…': \' does not close it
    else if (c === '"' || c === "'") q = c;
    else if (c === '\\') j++;
    else if (c === '(') depth++;
    else if (c === ')' && cases.length && cases[cases.length - 1] === depth) continue; // a case pattern's end
    else if (c === ')' && --depth === 0) return j;
  }
  // A case never closed: a word taken for one — read again as before cases were followed.
  if (!reading.cases || !cases.length) return -1;
  reading.cases = false;
  return substitutionEnd(cmd, i, reading);
}

// Shell words and operators, quotes removed. Unquoted parentheses separate commands (subshells,
// `$(…)`): what runs inside is read like the rest. A substitution bash runs although it sits in a word —
// `$(…)` or backticks inside double quotes, backticks outside quotes — comes out as a { sub } token;
// single quotes run nothing. Inside double quotes a backslash only escapes $ ` " \ (bash's rule: the
// backslashes of "C:\Program Files\Git\cmd\git.exe" stay).
function tokenize(cmd) {
  const out = [];
  let cur = '';
  let has = false;
  let q = null;
  const opaque = { '`': false, $: false }; // a `$(` (or a backtick) never closed: the next ones are data
  const reading = { cases: true }; // substitutionEnd: cases followed until one is left open
  const push = () => {
    if (cur || has) out.push(cur);
    cur = '';
    has = false;
  };
  for (let i = 0; i < cmd.length; i++) {
    tick();
    const c = cmd[i];
    const sub = !opaque[c] && (q === '"' || !q) && (c === '`' || (q === '"' && cmd.startsWith('$(', i) && !cmd.startsWith('$((', i)));
    const end = sub ? substitutionEnd(cmd, i, reading) : -1;
    if (sub && end < 0) opaque[c] = true; // each scan to the end happens once per kind: linear
    if (end > 0) {
      out.push({ sub: cmd.slice(c === '`' ? i + 1 : i + 2, end) });
      cur += cmd.slice(i, end + 1);
      has = true;
      i = end;
      continue;
    }
    if (q) {
      if (c === q[q.length - 1]) q = null;
      else if (c === '\\' && q === '"' && '$`"\\\n'.includes(cmd[i + 1] ?? '')) {
        if (cmd[++i] !== '\n') cur += cmd[i]; // a line continuation is removed
      }
      else if (c === '\\' && q === "$'" && i + 1 < cmd.length) cur += cmd[++i]; // $'a\'b' (escapes kept rough)
      else cur += c;
      continue;
    }
    if (c === '$' && cmd[i + 1] === "'") {
      q = "$'";
      has = true;
      i++;
    } else if (c === '"' || c === "'") {
      q = c;
      has = true;
    } else if (c === '\\' && cmd[i + 1] === '\n') i++; // a line continuation (liftHeredocs removes them already)
    else if (c === '\\' && i + 1 < cmd.length) {
      cur += cmd[++i];
      has = true;
    } else if (c === ' ' || c === '\t' || c === '\r') push();
    else if (cmd.startsWith('>|', i)) {
      push();
      out.push({ op: '>' }); // clobber: a plain redirection
      i++;
    } else if (['&&', '||', '>>', '<<'].includes(cmd.slice(i, i + 2))) {
      push();
      out.push({ op: cmd.slice(i, i + 2) });
      i++;
    } else if (';|&\n><()'.includes(c)) {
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

// Simple commands: { words, redirects, heredocs, scope } split on ; && || | & ( ) and newlines. A
// here-document's body is not part of the command line: it is the input of the command it follows.
// `scope` names the subshell a command runs in ('' outside any, '1', '1.2'…): a `cd` there ends with it.
// A command substitution's commands come first, in a scope of their own, read with the here-documents
// already lifted (`lifted`), down to SUB_DEPTH nested substitutions — deeper ones are not read.
const SUB_DEPTH = 16;
// A word holding a lifted here-document gets its body back: `"$(cat <<'EOF' … EOF)"` is the body itself
// (the value bash passes — `node -e`, `python3 -c`, `bash -c` read it as code), any other form keeps the
// body's text where its marker was.
const withBodies = (word, bodies) => word
  .replace(/\$\(\s*cat\s+<<\s*\0H(\d+)\s*\)/g, (_, n) => bodies[Number(n)] ?? '')
  .replace(/\0H(\d+)/g, (_, n) => bodies[Number(n)] ?? '');
export function shellCommands(cmd, lifted = null, depth = 0) {
  const { line, bodies } = lifted ? { line: String(cmd), bodies: lifted } : liftHeredocs(String(cmd || ''));
  const toks = tokenize(line);
  const list = [];
  const stack = ['']; // the scope of each open subshell, built once (not joined again per command)
  const inner = (id) => (stack[stack.length - 1] ? `${stack[stack.length - 1]}.${id}` : String(id));
  let next = 0;
  const fresh = () => ({ words: [], redirects: [], heredocs: [], scope: stack[stack.length - 1] });
  let cur = fresh();
  for (let i = 0; i < toks.length; i++) {
    tick();
    const t = toks[i];
    if (typeof t === 'string') cur.words.push(t.includes('\0H') ? withBodies(t, bodies) : t);
    else if (t.sub !== undefined) {
      if (depth >= SUB_DEPTH) continue;
      const scope = inner(++next);
      for (const s of shellCommands(t.sub, bodies, depth + 1)) list.push({ ...s, scope: s.scope ? `${scope}.${s.scope}` : scope });
    } else if (t.op === '(' || t.op === ')') {
      list.push(cur);
      if (t.op === '(') stack.push(inner(++next));
      else if (stack.length > 1) stack.pop();
      cur = fresh();
    }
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
    } else if (t.op === '<') {
      if (typeof toks[i + 1] === 'string') i++;
    } else {
      list.push(cur);
      cur = fresh();
    }
  }
  list.push(cur);
  return list.filter((c) => c.words.length || c.redirects.length);
}

const PREFIX = ['sudo', 'env', 'command', 'builtin', 'xargs', 'time', 'nice', 'nohup', 'exec', 'stdbuf', 'ionice'];
// The prefixes' options that take the next word as their value (`sudo -u me`, `env -u VAR`, `nice -n 10`,
// `xargs -I {}`).
const PREFIX_VALUE = {
  sudo: /^-[ugCDhpr]$/,
  env: /^(-[uC]|--unset|--chdir)$/,
  nice: /^(-n|--adjustment)$/,
  xargs: /^(-[ILnPsdEa]|--max-args|--max-procs|--delimiter|--arg-file|--replace|--max-lines|--max-chars|--eof)$/,
  ionice: /^-[cnpPu]$/,
  stdbuf: /^-[ioe]$/,
};
// git by any path or spelling Git Bash runs it under (`/usr/bin/git`, `C:\…\git.exe`, `Git.exe`).
export const isGit = (name) => /^git(\.exe)?$/i.test(name);
const KEYWORDS = ['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', '}'];

// The command a word list runs — VAR=value, prefixes (`sudo -u x`, `env -i`, `timeout 30`) and shell
// keywords (`then`, `do`, `{`, `!`) skipped: { name, args }.
export function invocation(words) {
  let k = 0;
  while (k < words.length) {
    const w = words[k].split(/[\\/]/).pop(); // a prefix by its path: /usr/bin/env, /usr/bin/xargs
    if (/^\w+=/.test(words[k]) || KEYWORDS.includes(w)) k++;
    else if (PREFIX.includes(w)) {
      k++;
      while (k < words.length && words[k].startsWith('-')) k += PREFIX_VALUE[w]?.test(words[k]) ? 2 : 1;
    } else if (w === 'timeout') {
      k++;
      while (k < words.length && words[k].startsWith('-')) k += /^(-s|-k|--signal|--kill-after)$/.test(words[k]) ? 2 : 1;
      k++; // the duration
    } else break;
  }
  return { name: (words[k] || '').split(/[\\/]/).pop(), args: words.slice(k + 1) };
}

// git [-C dir] [-c k=v] [--git-dir …] <sub> args → { sub, args, dirs } or null (`dirs`: the -C values,
// each relative to the previous one, as git applies them).
export function gitCall(words) {
  const { name, args } = invocation(words);
  if (!isGit(name)) return null;
  let j = 0;
  const dirs = [];
  while (j < args.length && args[j].startsWith('-')) {
    if (args[j] === '-C' && args[j + 1] !== undefined) dirs.push(args[j + 1]);
    j += /^(-C|-c|--git-dir|--work-tree|--namespace|--exec-path)$/.test(args[j]) ? 2 : 1;
  }
  return j < args.length ? { sub: args[j], args: args.slice(j + 1), dirs } : null;
}

// The folder each command of `cmds` (shellCommands) runs in, from `cwd`: `cd` and `pushd`/`popd` move it,
// until the end of the subshell they run in. A target the reader cannot resolve (`cd -`, `~`, a
// variable) leaves it where it was. `git -C` is the command's own: see `commandFolder`.
export function folders(cmds, cwd) {
  const dirs = new Map([['', cwd]]);
  const pushed = new Map();
  const at = (scope) => {
    for (let s = scope; ; s = s.includes('.') ? s.slice(0, s.lastIndexOf('.')) : '') {
      tick(); // deep nesting makes this walk slow: the budget bounds it
      if (dirs.has(s)) return dirs.get(s);
      if (s === '') return cwd;
    }
  };
  return cmds.map((c) => {
    const here = at(c.scope);
    const { name, args } = invocation(c.words);
    if (name === 'cd' || name === 'pushd') {
      const to = args.find((a) => !a.startsWith('-'));
      if (to && !/^~|\$/.test(to)) {
        if (name === 'pushd') pushed.set(c.scope, [...(pushed.get(c.scope) || []), here]);
        dirs.set(c.scope, resolve(here, to));
      }
    } else if (name === 'popd' && pushed.get(c.scope)?.length) dirs.set(c.scope, pushed.get(c.scope).pop());
    return here;
  });
}

// The folder a command works on: its shell folder, then `git -C`.
export const commandFolder = (c, here) => (gitCall(c.words)?.dirs || []).reduce((d, x) => resolve(d, x), here);

// bashWrites, every path absolute: each command read in its own folder (cd, pushd, subshells, git -C).
// `isProtected` receives absolute paths.
export function bashWritesIn(command, cwd, isProtected) {
  const cmds = shellCommands(command);
  const dirs = folders(cmds, cwd);
  return cmds.flatMap((c, i) => {
    const d = commandFolder(c, dirs[i]);
    return commandWrites(c, (p) => isProtected(resolve(d, p))).map((w) => ({ ...w, path: resolve(d, w.path) }));
  });
}

// (`open(` arguments read up to the next parenthesis, `[^()]`: `[^)]` rescans the rest of a long command
// at every `open(` — quadratic. A regex cannot be stopped by the reading budget: each one here is linear.)
const WRITE_CALL = /writeFile|appendFile|createWriteStream|rmSync|unlinkSync|renameSync|copyFileSync|cpSync|truncateSync|open\([^()]*,\s*['"][rwab]*[wax+]|write_text|write_bytes|File\.write|\.unlink\(|os\.remove|os\.rename|os\.replace|shutil\.(move|copy)|file_put_contents|unlink\(|rename\(/;
const INTERPRETERS = /^(node|deno|bun|python[\d.]*|ruby|perl|php)$/;
const SHELLS = /^(sh|bash|zsh|dash|ksh|ash)$/;
// rsync options whose value is a pattern or a program, not a path to write.
const RSYNC_VALUE = /^(--exclude|--include|--filter|--exclude-from|--include-from|--files-from|-e|--rsh|-f)$/;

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
  if (name === 'tee' || ['rm', 'rmdir', 'truncate', 'unlink', 'shred'].includes(name)) for (const a of bare) add(a, name);
  else if (name === 'sed' && args.some((a) => /^-[a-zA-Z]*i/.test(a) || a.startsWith('--in-place'))) for (const a of bare) add(a, 'sed -i');
  else if (['perl', 'ruby'].includes(name) && args.some((a) => /^-(?![MmIexXEW])[a-zA-Z]*i/.test(a))) for (const a of bare) add(a, `${name} -i`);
  else if (name === 'awk' && args.includes('inplace')) for (const a of bare) add(a, 'awk inplace');
  else if (name === 'mv') for (const a of bare) add(a, 'mv');
  else if (['cp', 'install', 'ln', 'rsync'].includes(name)) {
    const paths = args.filter((a, j) => !a.startsWith('-') && !(name === 'rsync' && j > 0 && RSYNC_VALUE.test(args[j - 1])));
    if (paths.length) add(paths[paths.length - 1], name);
  } else if (name === 'dd') for (const a of args.filter((x) => x.startsWith('of='))) add(a.slice(3), 'dd');
  else if (isGit(name)) {
    const call = gitCall(words);
    const indexOnly = call?.sub === 'restore' && call.args.some((a) => /^(--staged|-S)$/.test(a)) && !call.args.some((a) => /^(--worktree|-W)$/.test(a));
    if (call && ['checkout', 'restore', 'rm', 'mv'].includes(call.sub) && !indexOnly) for (const a of call.args.filter((x) => !x.startsWith('-'))) add(a, `git ${call.sub}`);
  } else if (SHELLS.test(name)) {
    const c = args.findIndex((a) => /^-[a-zA-Z]*c$/.test(a));
    if (c >= 0 && args[c + 1] !== undefined) inner(args[c + 1]);
    else if (!bare.length) for (const h of heredocs) inner(h); // the script comes on stdin
  } else if (name === 'eval') inner(args.join(' '));
  if (INTERPRETERS.test(name)) {
    for (const code of [...args, ...heredocs].filter((a) => WRITE_CALL.test(a))) {
      // A path-like word, matched from its first character only (the lookbehind): linear on a long word.
      for (const m of code.matchAll(/(?<![\w./-])[\w./-]+\.\w+/g)) add(m[0], `${name} script`);
    }
  }
  return found;
}

// The files a Bash command writes (or removes) among those `isProtected` accepts: [{ path, how }].
export function bashWrites(command, isProtected, depth = 0) {
  return shellCommands(command).flatMap((c) => commandWrites(c, isProtected, depth));
}

// The `git push` calls a Bash command makes: [{ args }] (the words after `push`). Read as commands, never
// as text: a commit message, a here-document given to `git commit -F -`, an `echo` naming a push are not
// pushes. Read inside: subshells and `$(…)`, `bash -c`/`sh -c` strings and here-documents fed to a shell,
// `eval`, prefixes (`env VAR=…`, `sudo`, `xargs`, `command`, `exec`, `nohup`, `time`, `timeout`), git by
// path (`/usr/bin/git`, `git.exe`) and its global options (`-C`, `-c`, `--no-pager`). Not read: a script
// or a shell alias (`gp`), a git alias (`git p`) — the documented limits.
export function gitPushes(command, depth = 0) {
  const found = [];
  for (const c of shellCommands(command)) {
    const { name, args } = invocation(c.words);
    if ((SHELLS.test(name) || name === 'eval') && depth < 4) {
      const k = args.findIndex((a) => /^-[a-zA-Z]*c$/.test(a));
      const inner = name === 'eval' ? [args.join(' ')] : k >= 0 && args[k + 1] !== undefined ? [args[k + 1]] : args.some((a) => !a.startsWith('-')) ? [] : c.heredocs;
      for (const s of inner) found.push(...gitPushes(s, depth + 1));
      continue;
    }
    const call = gitCall(c.words);
    // Through xargs, more refspecs come from its input (`open`): the command line does not list them all.
    if (call?.sub === 'push') found.push({ args: call.args, open: c.words.slice(0, c.words.length - args.length - 1).some((w) => w.split(/[\\/]/).pop() === 'xargs') });
  }
  return found;
}

// A push that publishes no code: a dry run, the deletion of remote branches (`--delete`/`-d` delete every
// ref named; `origin :a :b` when every refspec is a deletion), or the tags alone (`--tags` with no
// refspec — `git push origin main --tags` pushes main too). Through xargs (`open`), only the first two.
// Read in one pass as git parses them: an option's value is no flag (`-o -d`), short flags bundle (`-dn`,
// `-o<value>`), the last of `--x` / `--no-x` wins, everything after `--` is positional.
const PUSH_VALUE = /^(-o|--push-option|--receive-pack|--exec|--repo)$/;
export function publishesNoCode({ args, open = false }) {
  const on = { delete: false, 'dry-run': false, tags: false };
  const positional = [];
  for (let j = 0; j < args.length; j++) {
    const a = args[j];
    if (a === '--') {
      positional.push(...args.slice(j + 1));
      break;
    }
    if (PUSH_VALUE.test(a)) j++;
    else if (/^--(no-)?(delete|dry-run|tags)$/.test(a)) on[a.replace(/^--(no-)?/, '')] = !a.startsWith('--no-');
    else if (/^-[^-]/.test(a)) {
      for (let k = 1; k < a.length; k++) {
        if (a[k] === 'd') on.delete = true;
        else if (a[k] === 'n') on['dry-run'] = true;
        else if (a[k] === 'o') {
          if (k === a.length - 1) j++; // its value is the next word
          break; // or the rest of this one
        }
      }
    } else if (!a.startsWith('-')) positional.push(a);
  }
  if (on.delete || on['dry-run']) return true;
  if (open) return false;
  const refspecs = positional.slice(1);
  if (on.tags && !refspecs.length) return true;
  return refspecs.length > 0 && refspecs.every((r) => /^\+?:[^:]/.test(r));
}

// Does a Bash command run what only the user or the hooks may (review-gate.mjs refuses it)? A gate hook
// called by hand, Kaizen's `contract open`, or an inline / here-document script calling the state
// writers. Read command by command: a commit message or a grep naming them is not a call. A script file
// that imports them is not seen (the "script in between" limit).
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
    if (i >= 1 && args[i + 1] === 'open' && /(^|[\\/])kaizen\.mjs$|^\$/.test(args[i - 1])) return true;
    // Inline code (-e, -p, --eval=…, `deno eval`), and a here-document when no script file reads it.
    const inline = args.flatMap((a, j) => (/^--(eval|print)=/.test(a) ? [a.replace(/^--\w+=/, '')] : j > 0 && /^(-e|-p|--eval|--print|eval)$/.test(args[j - 1]) ? [a] : []));
    const script = args.some((a) => !a.startsWith('-') && /\.(c|m)?[jt]sx?$/.test(a));
    if ([...inline, ...(script ? [] : c.heredocs)].some((s) => WRITERS.test(s))) return true;
  }
  return false;
}
