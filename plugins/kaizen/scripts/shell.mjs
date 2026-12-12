// Kaizen — reading a Bash command the way the gates need it: its simple commands, what each one writes,
// what a `git commit` in it will record. Not a shell parser: enough to see the common ways a command
// writes a file, and to fail closed (read more, not less) when the text is unusual. Shared by
// contract-gate.mjs (writes to the contract and the configuration), weakening-gate.mjs (the commit and
// what the same command changes first), secret-gate.mjs (secrets.mjs commitPlan) and review-gate.mjs
// (calls of the gates' private state).

import { resolve } from 'node:path';

const posix = (p) => String(p).split('\\').join('/').replace(/^\.\//, '');

// Here-documents out of the command line: each body (its lines are data — an apostrophe there opens no
// quote) is lifted out and replaced by a `\0H<n>` word after its `<<`, so the command it feeds can read
// it. `<<<` (a here-string) and `<<` inside `((…))` are not here-documents. A here-document whose
// delimiter line never comes is not lifted: its lines stay commands (closed, not open). Comments go.
// A `$(…)` or backticks inside double quotes are commands again — Claude Code's own commit form,
// `git commit -m "$(cat <<'EOF' … EOF)"`, has its message lifted out like any here-document.
function liftHeredocs(cmd) {
  const bodies = [];
  const pending = [];
  let out = '';
  // Where we are: [] the command line; '"' or "'" a quote; { depth } a `$(…)` opened inside double
  // quotes (its own unquoted parentheses counted); '`' backticks opened inside double quotes.
  const stack = [];
  let arith = 0;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    const top = stack[stack.length - 1];
    if (top === "'") {
      out += c;
      if (c === "'") stack.pop();
      continue;
    }
    if (top === '"') {
      out += c;
      if (c === '"') stack.pop();
      else if (c === '\\' && i + 1 < cmd.length) out += cmd[++i];
      else if (c === '`') stack.push('`');
      else if (c === '$' && cmd[i + 1] === '(' && cmd[i + 2] !== '(') {
        out += '(';
        i++;
        stack.push({ depth: 0 });
      }
      continue;
    }
    if (top === '`' && c === '`') {
      out += c;
      stack.pop();
      continue;
    }
    if (typeof top === 'object' && c === ')' && !(arith && cmd.startsWith('))', i))) {
      out += c;
      if (top.depth-- === 0) stack.pop();
      continue;
    }
    if (typeof top === 'object' && c === '(' && cmd[i + 1] !== '(') top.depth++;
    if (c === '"' || c === "'") stack.push(c);
    else if (c === '\\') {
      out += c + (cmd[i + 1] ?? '');
      i++;
      continue;
    } else if (c === '#' && (out === '' || /[\s;&|()]$/.test(out))) {
      while (i + 1 < cmd.length && cmd[i + 1] !== '\n') i++; // a comment, to the end of the line
      continue;
    } else if (cmd.startsWith('((', i)) {
      arith++;
      out += '((';
      i++;
      continue;
    } else if (arith && cmd.startsWith('))', i)) {
      arith--;
      out += '))';
      i++;
      continue;
    } else if (cmd.startsWith('<<<', i)) {
      out += '<<<';
      i += 2;
      continue;
    } else if (!arith && cmd.startsWith('<<', i)) {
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
      let open = false;
      for (const h of pending) {
        if (open) {
          bodies.push('');
          continue;
        }
        const start = j;
        const lines = [];
        let found = false;
        while (j < cmd.length) {
          const nl = cmd.indexOf('\n', j);
          const end = nl === -1 ? cmd.length : nl;
          const line = cmd.slice(j, end);
          j = end + 1;
          if ((h.strip ? line.replace(/^\t+/, '') : line) === h.delim) {
            found = true;
            break;
          }
          lines.push(line);
        }
        if (!found) {
          j = start; // no delimiter: the lines stay on the command line
          open = true;
          bodies.push('');
          continue;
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

// The command line without its here-document bodies.
export const withoutHeredocs = (cmd) => liftHeredocs(String(cmd || '')).line.replace(/\0H\d+/g, 'EOF');

// Where a command substitution opened at i ends: the `)` closing `$(` (quotes inside skipped) or the
// next unescaped backtick. -1 when it never closes.
function substitutionEnd(cmd, i) {
  if (cmd[i] === '`') {
    for (let j = i + 1; j < cmd.length; j++) {
      if (cmd[j] === '\\') j++;
      else if (cmd[j] === '`') return j;
    }
    return -1;
  }
  let depth = 0;
  let q = null;
  for (let j = i + 1; j < cmd.length; j++) {
    const c = cmd[j];
    if (q) {
      if (c === q) q = null;
      else if (c === '\\' && q === '"') j++;
    } else if (c === '"' || c === "'") q = c;
    else if (c === '\\') j++;
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return j;
  }
  return -1;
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
  let opaque = false;
  const push = () => {
    if (cur || has) out.push(cur);
    cur = '';
    has = false;
  };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    const sub = !opaque && (q === '"' || !q) && (c === '`' || (q === '"' && cmd.startsWith('$(', i) && !cmd.startsWith('$((', i)));
    const end = sub ? substitutionEnd(cmd, i) : -1;
    if (sub && end < 0) opaque = true; // never closed: the rest is read as data (and each scan stays one)
    if (end > 0) {
      out.push({ sub: cmd.slice(c === '`' ? i + 1 : i + 2, end) });
      cur += cmd.slice(i, end + 1);
      has = true;
      i = end;
      continue;
    }
    if (q) {
      if (c === q) q = null;
      else if (c === '\\' && q === '"' && '$`"\\\n'.includes(cmd[i + 1] ?? '')) cur += cmd[++i];
      else cur += c;
      continue;
    }
    if (c === '"' || c === "'") {
      q = c;
      has = true;
    } else if (c === '\\' && i + 1 < cmd.length) {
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
    const t = toks[i];
    if (typeof t === 'string') cur.words.push(t);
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
    const w = words[k];
    if (/^\w+=/.test(w) || KEYWORDS.includes(w)) k++;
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

const WRITE_CALL = /writeFile|appendFile|createWriteStream|rmSync|unlinkSync|renameSync|copyFileSync|cpSync|truncateSync|open\([^)]*,\s*['"][rwab]*[wax+]|write_text|write_bytes|File\.write|\.unlink\(|os\.remove|os\.rename|os\.replace|shutil\.(move|copy)|file_put_contents|unlink\(|rename\(/;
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
      for (const m of code.matchAll(/[\w./-]+\.\w+/g)) add(m[0], `${name} script`);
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
    if (call?.sub === 'push') found.push({ args: call.args, open: c.words.slice(0, c.words.length - args.length - 1).includes('xargs') });
  }
  return found;
}

// A push that publishes no code: a dry run, the deletion of remote branches (`--delete`/`-d` delete every
// ref named; `origin :a :b` when every refspec is a deletion), or the tags alone (`--tags` with no
// refspec — `git push origin main --tags` pushes main too). Through xargs (`open`), only the first two.
const PUSH_VALUE = /^(-o|--push-option|--receive-pack|--exec|--repo)$/;
export function publishesNoCode({ args, open = false }) {
  if (args.some((a) => /^(--delete|-d|--dry-run|-n)$/.test(a))) return true;
  if (open) return false;
  const refspecs = args.filter((a, j) => !a.startsWith('-') && !(j > 0 && PUSH_VALUE.test(args[j - 1]))).slice(1);
  if (args.includes('--tags') && !refspecs.length) return true;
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
