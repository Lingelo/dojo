// Frozen contract: what is frozen in agent-skills' files, the file after an edit, the phase, and the
// PreToolUse hook that stops an edit of the contract while building.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { applyEdit, bashWrites, callsGateState, contractChange, contractOf, phaseForCommand, phaseOf, setPhase } from '../scripts/contract.mjs';
import { DEFAULT_CONFIG, loadConfig, writeState } from '../scripts/lib.mjs';
import { PLUGIN, POST_EDIT, cleanup, hook, tempRepo, writeFiles, statePath } from './helpers.mjs';

const GATE = join(PLUGIN, 'scripts', 'contract-gate.mjs');
const CONFIG = DEFAULT_CONFIG;

const SPEC = [
  '# Spec: Cart totals',
  '',
  '## Objective',
  'Totals per cart.',
  '',
  '## Success Criteria',
  '- Totals are exact to the cent',
  '- Over 10,000 orders refused with a message',
  '  (shown to the user)',
  '',
  '## Open Questions',
  '- none',
  '',
].join('\n');

const TODO = [
  '# Tasks',
  '',
  '## Task 1: Totals',
  '',
  '**Description:** Compute totals.',
  '',
  '**Acceptance criteria:**',
  '- [ ] Sum of lines equals the total',
  '- [ ] Rounding is half-even',
  '',
  '**Verification:**',
  '- [ ] Tests pass: `npm test`',
  '',
].join('\n');

const CONSTRAINTS = [
  '# Constraints',
  '',
  'Last reviewed: 2026-08-08 by someone',
  '',
  '## Enforced with numbers',
  '',
  '| Dimension | Rule | Checked by | Runs at |',
  '|-----------|------|-----------|---------|',
  '| Coverage | Changed lines ≥ 80% covered | `vitest run --coverage` | CI |',
  '',
  '## Measured, not yet enforced',
  '',
  '| Metric | Today | Direction |',
  '|--------|-------|-----------|',
  '| Project coverage | 62.4% | must not fall |',
  '',
  '## Exceptions',
  '',
  '| ID | Rule | Path | Reason | Owner | Expires |',
  '|----|------|------|--------|-------|---------|',
  '',
].join('\n');

test('contractOf: success criteria of a spec, acceptance criteria of tasks, CONSTRAINTS.md but its measures', () => {
  assert.deepEqual(contractOf('SPEC.md', SPEC, CONFIG).items, ['Totals are exact to the cent', 'Over 10,000 orders refused with a message (shown to the user)']);
  assert.equal(contractOf('SPEC-cart.md', SPEC, CONFIG).kind, 'spec');
  assert.equal(contractOf('spec/billing.md', SPEC, CONFIG).kind, 'spec');
  assert.equal(contractOf('docs/SPEC.md', SPEC, CONFIG).kind, 'spec');
  // Ticks do not count: the build checks the boxes.
  assert.deepEqual(contractOf('tasks/todo.md', TODO, CONFIG).items, ['Sum of lines equals the total', 'Rounding is half-even']);
  assert.deepEqual(contractOf('tasks/todo.md', TODO.replace('- [ ] Sum', '- [x] Sum'), CONFIG).items, contractOf('tasks/todo.md', TODO, CONFIG).items);
  const c = contractOf('CONSTRAINTS.md', CONSTRAINTS, CONFIG);
  assert.equal(c.kind, 'constraints');
  assert.ok(c.items.some((i) => i.includes('Changed lines ≥ 80% covered')));
  assert.ok(!c.items.some((i) => /62\.4|Last reviewed/.test(i)), 'measures and the review date are free');
  // No contract: not a contract file, no section, no file.
  assert.equal(contractOf('src/a.js', SPEC, CONFIG), null);
  assert.equal(contractOf('SPEC.md', '# Spec\n\n## Objective\nx\n', CONFIG), null);
  assert.equal(contractOf('SPEC.md', null, CONFIG), null);
  assert.equal(contractOf('README.md', SPEC, CONFIG), null);
  // A path the user freezes: the whole file.
  const frozen = { ...CONFIG, contract: { ...CONFIG.contract, frozen: ['tests/acceptance/**'] } };
  assert.equal(contractOf('tests/acceptance/cart.test.js', 'a\nb\n', frozen).kind, 'frozen');
});

test('contractChange: removing or rewording a criterion is a change; ticking, adding, editing elsewhere are not', () => {
  const change = (rel, a, b) => contractChange(rel, a, b, CONFIG);
  assert.equal(change('SPEC.md', SPEC, SPEC.replace('Totals per cart.', 'Totals per cart, in euros.')), null);
  assert.equal(change('SPEC.md', SPEC, SPEC.replace('- none', '- none\n- what about taxes?')), null);
  assert.equal(change('SPEC.md', SPEC, SPEC.replace('- Totals are exact', '- Totals shown in the header\n- Totals are exact')), null, 'a criterion added');
  const reworded = change('SPEC.md', SPEC, SPEC.replace('exact to the cent', 'roughly right'));
  assert.deepEqual(reworded.removed, ['Totals are exact to the cent']);
  assert.ok(change('SPEC.md', SPEC, SPEC.replace('- Over 10,000 orders refused with a message\n  (shown to the user)\n', '')));
  assert.ok(change('SPEC.md', SPEC, SPEC.replace(/## Success Criteria[\s\S]*?## Open/, '## Open')), 'section removed');
  assert.equal(change('SPEC.md', null, SPEC), null, 'a new spec has no contract yet');
  assert.equal(change('SPEC.md', '# Spec\n\n## Objective\nx\n', SPEC), null, 'no section before: nothing frozen yet');
  // Whitespace and CRLF do not count.
  assert.equal(change('SPEC.md', SPEC, SPEC.replace(/\n/g, '\r\n').replace('exact to', 'exact   to')), null);
  // tasks/: ticking and a new task are free, dropping a criterion is not.
  assert.equal(change('tasks/todo.md', TODO, TODO.replace(/- \[ \]/g, '- [x]')), null);
  assert.equal(change('tasks/todo.md', TODO, `${TODO}\n## Task 2: Taxes\n\n**Acceptance criteria:**\n- [ ] VAT applied\n`), null);
  assert.ok(change('tasks/todo.md', TODO, TODO.replace('- [ ] Rounding is half-even\n', '')));
  assert.equal(change('tasks/todo.md', TODO, TODO.replace('`npm test`', '`npm test -- --ci`')), null, 'verification lines are not the contract');
  // CONSTRAINTS.md: any change, additions included; the measures stay free.
  assert.ok(change('CONSTRAINTS.md', CONSTRAINTS, CONSTRAINTS.replace('≥ 80%', '≥ 60%')));
  assert.ok(change('CONSTRAINTS.md', CONSTRAINTS, CONSTRAINTS.replace('|----|------|------|--------|-------|---------|\n', '|----|------|------|--------|-------|---------|\n| W1 | `no-any` | `src/**` | later | me | 2027-01-01 |\n')), 'a new exception lowers the bar');
  assert.equal(change('CONSTRAINTS.md', CONSTRAINTS, CONSTRAINTS.replace('62.4%', '64.0%').replace('2026-08-08', '2026-12-12')), null);
  assert.equal(change('CONSTRAINTS.md', CONSTRAINTS, CONSTRAINTS.replace('| Coverage | Changed', '| Coverage   |   Changed')), null, 'table padding');
});

test('applyEdit: the file as Write, Edit and MultiEdit would leave it; null when the edit cannot apply', () => {
  assert.equal(applyEdit('a b a', 'Write', { content: 'x' }), 'x');
  assert.equal(applyEdit('a b a', 'Edit', { old_string: 'a', new_string: 'c' }), 'c b a');
  assert.equal(applyEdit('a b a', 'Edit', { old_string: 'a', new_string: 'c', replace_all: true }), 'c b c');
  assert.equal(applyEdit('a b a', 'Edit', { old_string: 'z', new_string: 'c' }), null);
  assert.equal(applyEdit('a b a', 'MultiEdit', { edits: [{ old_string: 'b', new_string: 'B' }, { old_string: 'B a', new_string: 'done' }] }), 'a done');
  assert.equal(applyEdit('a', 'MultiEdit', { edits: [{ old_string: 'q', new_string: 'B' }] }), null);
  assert.equal(applyEdit('a\r\nb', 'Edit', { old_string: 'a\nb', new_string: 'c' }), 'c', 'CRLF file, LF edit');
  assert.equal(applyEdit('a', 'NotebookEdit', {}), null);
});

test('bashWrites: a command that writes a contract file, not one that reads it', () => {
  const isContract = (p) => /(^|\/)(SPEC\.md|CONSTRAINTS\.md|tasks\/todo\.md)$/.test(p);
  const writes = (c) => bashWrites(c, isContract).map((w) => w.path);
  for (const c of ['cat SPEC.md', 'grep -n Success SPEC.md', 'sed -n 1,20p SPEC.md', 'cp SPEC.md /tmp/spec.md', 'git add SPEC.md && git commit -m "x > SPEC.md"', 'cat SPEC.md > /tmp/x 2>&1', 'wc -l tasks/todo.md | tee /tmp/count']) assert.deepEqual(writes(c), [], c);
  assert.deepEqual(writes('echo "- x" >> SPEC.md'), ['SPEC.md']);
  assert.deepEqual(writes('cat > ./CONSTRAINTS.md <<EOF\nx\nEOF'), ['./CONSTRAINTS.md']);
  assert.deepEqual(writes("sed -i 's/80%/60%/' CONSTRAINTS.md"), ['CONSTRAINTS.md']);
  assert.deepEqual(writes("perl -pi -e 's/a/b/' tasks/todo.md"), ['tasks/todo.md']);
  assert.deepEqual(writes('echo x | tee -a SPEC.md'), ['SPEC.md']);
  assert.deepEqual(writes('cp /tmp/new.md SPEC.md'), ['SPEC.md']);
  assert.deepEqual(writes('mv SPEC.md SPEC.old'), ['SPEC.md']);
  assert.deepEqual(writes('rm -f tasks/todo.md'), ['tasks/todo.md']);
  assert.deepEqual(writes('git checkout -- SPEC.md'), ['SPEC.md']);
  assert.deepEqual(writes('git restore --source=HEAD~1 CONSTRAINTS.md'), ['CONSTRAINTS.md']);
  assert.deepEqual(writes(`node -e "require('fs').writeFileSync('SPEC.md', '')"`), ['SPEC.md']);
  assert.deepEqual(writes(`python3 -c "open('CONSTRAINTS.md','w').write('')"`), ['CONSTRAINTS.md']);
  assert.deepEqual(writes(`node -e "console.log(require('fs').readFileSync('SPEC.md','utf8'))"`), []);
});

test('review findings: here-documents, shells, git -C, >|, r+ and perl -M are read right', () => {
  const isContract = (p) => /(^|\/)(SPEC\.md|CONSTRAINTS\.md|tasks\/todo\.md)$/.test(p);
  const writes = (c) => bashWrites(c, isContract).map((w) => w.path);
  assert.deepEqual(writes("python3 - <<'EOF'\nopen('SPEC.md', 'w').write('')\nEOF"), ['SPEC.md']);
  assert.deepEqual(writes("node <<EOF\nrequire('fs').writeFileSync('CONSTRAINTS.md', '')\nEOF"), ['CONSTRAINTS.md']);
  assert.deepEqual(writes('bash -c "echo x > SPEC.md"'), ['SPEC.md']);
  assert.deepEqual(writes('git -C . checkout -- SPEC.md'), ['SPEC.md']);
  assert.deepEqual(writes('echo x >| SPEC.md'), ['SPEC.md']);
  assert.deepEqual(writes(`python3 -c "open('SPEC.md','r+').write('')"`), ['SPEC.md']);
  assert.deepEqual(writes("cat <<EOF\ndon't\nEOF\nrm SPEC.md"), ['SPEC.md'], 'an apostrophe in a here-document');
  assert.deepEqual(writes("perl -Mstrict -ne 'print if /x/' SPEC.md"), []);
  assert.deepEqual(writes("cat <<'EOF' > /tmp/notes.md\nSPEC.md > x\nEOF"), [], 'a here-document body is data');
  // Claude Code's commit form: a here-document inside "$(…)" is data too, apostrophes and `1)` included.
  assert.deepEqual(writes("git commit -m \"$(cat <<'EOF'\nfix: don't\n\nWe no longer `rm SPEC.md` by hand.\nEOF\n)\""), []);
  assert.deepEqual(writes("git commit -m \"$(cat <<'EOF'\nsteps:\n1) `rm SPEC.md`\nEOF\n)\""), []);
  assert.deepEqual(writes('x="$(bash <<\'EOF\'\nrm SPEC.md\nEOF\n)"'), ['SPEC.md'], 'a shell fed inside a substitution');
});

test('reader review: a here-document in "$(…)" is the value bash passes; nesting, $\'…\', prefixes by path', () => {
  const isContract = (p) => /(^|\/)(SPEC\.md|CONSTRAINTS\.md|tasks\/todo\.md)$/.test(p);
  const writes = (c) => bashWrites(c, isContract).map((w) => w.path);
  // The inline code of `-c`/`-e` given as "$(cat <<'EOF' … EOF)" is read as code.
  assert.deepEqual(writes("python3 -c \"$(cat <<'EOF'\nopen('SPEC.md', 'w').write('x')\nEOF\n)\""), ['SPEC.md']);
  assert.deepEqual(writes("node -e \"$(cat <<'EOF'\nrequire('fs').writeFileSync('SPEC.md', '')\nEOF\n)\""), ['SPEC.md']);
  assert.deepEqual(writes("bash -c \"$(cat <<'EOF'\nrm SPEC.md\nEOF\n)\""), ['SPEC.md']);
  assert.equal(callsGateState("node -e \"$(cat <<'EOF'\nimport('./plugins/kaizen/scripts/contract.mjs').then((m) => m.setPhase('.', '*', 'open', 'cli'))\nEOF\n)\""), true);
  // A here-document waiting on the outer line takes its body after the substitution, not inside it.
  assert.deepEqual(writes('cat <<EOF; x="$(\nrm SPEC.md\n)"\nbody line\nEOF'), ['SPEC.md']);
  assert.deepEqual(writes('cat <<EOF; x=$(\nrm SPEC.md\n)\nbody line\nEOF'), ['SPEC.md']);
  // $'…' (an escaped apostrophe inside) closes; the substitutions after it are read.
  assert.deepEqual(writes("x=\"$(printf $'a\\'b')\"; y=\"$(rm SPEC.md)\""), ['SPEC.md']);
  assert.deepEqual(writes('/usr/bin/env rm SPEC.md'), ['SPEC.md'], 'a prefix called by its path');
});

test('second review: here-strings, arithmetic, unterminated here-documents, shell grammar, comments', () => {
  const isContract = (p) => /(^|\/)(SPEC\.md|CONSTRAINTS\.md|tasks\/todo\.md)$/.test(p);
  const writes = (c) => bashWrites(c, isContract).map((w) => w.path);
  assert.deepEqual(writes('read -r v <<< "$x"\nrm SPEC.md'), ['SPEC.md'], 'a here-string is no here-document');
  assert.deepEqual(writes('n=$((1<<3))\nrm SPEC.md'), ['SPEC.md'], 'a shift is no here-document');
  assert.deepEqual(writes('cat <<EOF\nno delimiter\nrm SPEC.md'), ['SPEC.md'], 'no delimiter line: the lines stay commands');
  assert.deepEqual(writes('if true; then rm SPEC.md; fi'), ['SPEC.md']);
  assert.deepEqual(writes('(rm SPEC.md)'), ['SPEC.md']);
  assert.deepEqual(writes('true && { rm SPEC.md; }'), ['SPEC.md']);
  assert.deepEqual(writes("timeout 30 sed -i '/x/d' CONSTRAINTS.md"), ['CONSTRAINTS.md']);
  assert.deepEqual(writes('sudo -u me rm SPEC.md'), ['SPEC.md']);
  assert.deepEqual(writes("# don't\nrm SPEC.md"), ['SPEC.md'], 'an apostrophe in a comment');
  assert.deepEqual(writes('rsync -a src/ dst/ --exclude SPEC.md'), []);
  assert.deepEqual(writes('git restore --staged SPEC.md'), [], 'the index only');
  assert.deepEqual(writes('git restore --staged --worktree SPEC.md'), ['SPEC.md']);
});

test('second review: the gates\' private state, read command by command', () => {
  for (const c of ['if true; then node "$K" contract open; fi', '(node "$K" contract open)', 'node --eval="m.setPhase(1)"', "node - <<'EOF'\nsetPhase()\nEOF"]) assert.equal(callsGateState(c), true, c);
  for (const c of ["node tool.mjs <<'EOF'\nsetPhase is a word here\nEOF", 'node other-tool.mjs contract open', 'git commit -m "node $K contract open"', 'grep -rn setPhase scripts']) assert.equal(callsGateState(c), false, c);
});

test('review findings: task acceptance headers in their other spellings', () => {
  const a = '## Task 1: X\n\n**Acceptance criteria**:\n- [ ] One\n\n**Verification:**\n- [ ] `npm test`\n';
  const b = '## Task 1: X\n\n### Acceptance criteria\n- [ ] One\n\n### Verification\n- [ ] `npm test`\n';
  assert.deepEqual(contractOf('tasks/todo.md', a, CONFIG).items, ['One']);
  assert.deepEqual(contractOf('tasks/todo.md', b, CONFIG).items, ['One']);
});

test('phase: frozen by default, opened by the spec commands, closed by build commands', () => {
  assert.equal(phaseForCommand('kaizen:spec'), 'open');
  assert.equal(phaseForCommand('/kaizen:plan'), 'open');
  assert.equal(phaseForCommand('kaizen:constraints'), 'open');
  assert.equal(phaseForCommand('kaizen:build'), 'frozen');
  assert.equal(phaseForCommand('kaizen:build-fork'), 'frozen');
  assert.equal(phaseForCommand('kaizen:review'), 'frozen');
  assert.equal(phaseForCommand('kaizen:learn'), 'frozen');
  assert.equal(phaseForCommand('kaizen:ideate'), null);
  assert.equal(phaseForCommand('other:spec'), null);
  const dir = tempRepo({ 'README.md': '# x\n' });
  try {
    assert.equal(phaseOf(dir, 'S1').phase, 'frozen');
    setPhase(dir, 'S1', 'open', 'kaizen:spec');
    assert.deepEqual([phaseOf(dir, 'S1').phase, phaseOf(dir, 'S2').phase], ['open', 'frozen']);
    setPhase(dir, '*', 'open', 'cli');
    assert.equal(phaseOf(dir, 'S2').phase, 'open', 'opened for the repository from the terminal');
    setPhase(dir, '*', 'frozen', 'cli');
    setPhase(dir, 'S1', 'frozen', 'kaizen:build');
    assert.equal(phaseOf(dir, 'S1').phase, 'frozen');
  } finally {
    cleanup(dir);
  }
});

// --- The hook -------------------------------------------------------------------------------------

function edit(dir, file, old_string, new_string, extra = {}) {
  return hook(GATE, { cwd: dir, session_id: 'S1', tool_name: 'Edit', tool_input: { file_path: join(dir, file), old_string, new_string }, ...extra });
}
function bash(dir, command, extra = {}) {
  return hook(GATE, { cwd: dir, session_id: 'S1', tool_name: 'Bash', tool_input: { command }, ...extra });
}
function expand(dir, command_name, session = 'S1') {
  return hook(GATE, { cwd: dir, session_id: session, hook_event_name: 'UserPromptExpansion', command_name, command_args: '' }, ['--phase']);
}
function kaizenRepo(extra = {}) {
  return tempRepo({ '.kaizen/config.json': {}, 'SPEC.md': SPEC, 'tasks/todo.md': TODO, 'CONSTRAINTS.md': CONSTRAINTS, ...extra });
}
const friction = (dir) => readFileSync(statePath(dir, 'friction.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('hook: a criterion reworded while building is stopped once, then the same edit asks the user', () => {
  const dir = kaizenRepo();
  try {
    let r = edit(dir, 'SPEC.md', 'exact to the cent', 'roughly right');
    assert.equal(r.code, 2, r.stderr);
    assert.match(r.stderr, /SPEC\.md/);
    assert.match(r.stderr, /Totals are exact to the cent/);
    assert.match(r.stderr, /AskUserQuestion/);
    assert.match(r.stderr, /\/kaizen:spec/);
    r = edit(dir, 'SPEC.md', 'exact to the cent', 'roughly right');
    assert.equal(r.code, 0);
    assert.equal(r.json.hookSpecificOutput.permissionDecision, 'ask');
    // Single use: a third attempt is stopped again.
    assert.equal(edit(dir, 'SPEC.md', 'exact to the cent', 'roughly right').code, 2);
    // Another change is a new question.
    assert.equal(edit(dir, 'SPEC.md', 'exact to the cent', 'close enough').code, 2);
    assert.deepEqual(friction(dir).map((e) => `${e.gate}:${e.kind}`), ['contract:asked', 'contract:confirm_asked', 'contract:asked', 'contract:asked']);
  } finally {
    cleanup(dir);
  }
});

test('hook: ticking, adding, other sections and new files pass while building', () => {
  const dir = kaizenRepo();
  try {
    assert.equal(edit(dir, 'tasks/todo.md', '- [ ] Sum', '- [x] Sum').code, 0);
    assert.equal(edit(dir, 'SPEC.md', 'Totals per cart.', 'Totals per cart, in euros.').code, 0);
    assert.equal(edit(dir, 'SPEC.md', '- Totals are exact', '- Totals are shown in the header\n- Totals are exact').code, 0);
    assert.equal(edit(dir, 'CONSTRAINTS.md', '62.4%', '65.0%').code, 0);
    assert.equal(edit(dir, 'src/cart.js', 'a', 'b').code, 0, 'not a contract file');
    assert.equal(hook(GATE, { cwd: dir, session_id: 'S1', tool_name: 'Write', tool_input: { file_path: join(dir, 'SPEC-taxes.md'), content: SPEC } }).code, 0, 'a new delta spec');
    assert.equal(edit(dir, 'SPEC.md', 'not in the file', 'x').code, 0, 'an edit that cannot apply: the tool fails by itself');
    assert.equal(bash(dir, 'cat SPEC.md && grep -c "\\- \\[x\\]" tasks/todo.md').code, 0);
  } finally {
    cleanup(dir);
  }
});

test('hook: Write, MultiEdit and Bash are judged too; CONSTRAINTS.md thresholds are frozen', () => {
  const dir = kaizenRepo();
  try {
    assert.equal(hook(GATE, { cwd: dir, session_id: 'S1', tool_name: 'Write', tool_input: { file_path: join(dir, 'SPEC.md'), content: '# Spec\n' } }).code, 2);
    assert.equal(hook(GATE, { cwd: dir, session_id: 'S1', tool_name: 'MultiEdit', tool_input: { file_path: join(dir, 'tasks/todo.md'), edits: [{ old_string: '- [ ] Rounding is half-even\n', new_string: '' }] } }).code, 2);
    assert.equal(edit(dir, 'CONSTRAINTS.md', '≥ 80%', '≥ 60%').code, 2);
    const r = bash(dir, "sed -i 's/80%/60%/' CONSTRAINTS.md");
    assert.equal(r.code, 2);
    assert.match(r.stderr, /Edit tool/);
    // The first filter reads the command without its quotes and continuations, as the reader does.
    for (const c of ["r''m SPEC.md", 's""ed -i s/80%/60%/ CONSTRAINTS.md', 'r\\\nm SPEC.md']) assert.equal(bash(dir, c).code, 2, c);
    assert.equal(bash(dir, 'cat > SPEC-new.md <<EOF\n# x\nEOF').code, 0, 'a file that does not exist yet');
  } finally {
    cleanup(dir);
  }
});

test('hook: the phase — /kaizen:spec opens the contract, a code edit or /kaizen:build freezes it again', () => {
  const dir = kaizenRepo({ 'src/cart.js': 'export const a = 1;\n' });
  try {
    assert.equal(expand(dir, 'kaizen:spec').code, 0);
    assert.equal(edit(dir, 'SPEC.md', 'exact to the cent', 'exact to the tenth of a cent').code, 0);
    assert.equal(edit(dir, 'SPEC.md', 'exact to the cent', 'x', { session_id: 'S2' }).code, 2, 'another session stays frozen');
    // A code file edited: the build has started.
    hook(POST_EDIT, { cwd: dir, session_id: 'S1', tool_name: 'Edit', tool_input: { file_path: join(dir, 'src/cart.js') } });
    assert.equal(edit(dir, 'SPEC.md', 'exact to the cent', 'x').code, 2);
    expand(dir, 'kaizen:plan');
    assert.equal(edit(dir, 'tasks/todo.md', '- [ ] Rounding is half-even\n', '').code, 0);
    expand(dir, 'kaizen:build');
    assert.equal(edit(dir, 'tasks/todo.md', '- [ ] Rounding is half-even\n', '').code, 2);
    // Markdown edits do not close the phase.
    expand(dir, 'kaizen:spec');
    hook(POST_EDIT, { cwd: dir, session_id: 'S1', tool_name: 'Edit', tool_input: { file_path: join(dir, 'SPEC.md') } });
    assert.equal(edit(dir, 'SPEC.md', 'exact to the cent', 'x').code, 0);
  } finally {
    cleanup(dir);
  }
});

test('hook: /kaizen:constraints stays open while it installs its tools; a typed build freezes a contract opened from a terminal', () => {
  const dir = kaizenRepo({ 'package.json': '{}\n' });
  try {
    expand(dir, 'kaizen:constraints');
    hook(POST_EDIT, { cwd: dir, session_id: 'S1', tool_name: 'Edit', tool_input: { file_path: join(dir, 'package.json') } });
    assert.equal(edit(dir, 'CONSTRAINTS.md', '≥ 80%', '≥ 70%').code, 0, 'the constraints phase installs scripts and CI');
    // What `contract open` from a terminal writes (the checkout's phase.json).
    writeState(dir, 'phase.json', { repo: { phase: 'open', by: 'cli', at: new Date().toISOString() } });
    assert.equal(edit(dir, 'SPEC.md', 'exact to the cent', 'x', { session_id: 'S3' }).code, 0);
    expand(dir, 'kaizen:build', 'S3');
    assert.equal(edit(dir, 'SPEC.md', 'exact to the cent', 'x', { session_id: 'S3' }).code, 2);
  } finally {
    cleanup(dir);
  }
});

test('hook: loosening a gate in .kaizen/config.json or config.local.json is the user\'s call, whatever the phase', () => {
  const dir = kaizenRepo();
  const write = (file, content, session = 'S1') => hook(GATE, { cwd: dir, session_id: session, tool_name: 'Write', tool_input: { file_path: join(dir, '.kaizen', file), content } });
  try {
    expand(dir, 'kaizen:spec');
    let r = write('config.json', JSON.stringify({ weakening: { enabled: false } }));
    assert.equal(r.code, 2);
    assert.match(r.stderr, /weakening\.enabled/);
    assert.equal(write('config.local.json', JSON.stringify({ contract: { enabled: false } }), 'S2').code, 2);
    assert.equal(write('config.local.json', JSON.stringify({ weakening: { ignore: ['**'] } }), 'S3').code, 2);
    assert.equal(write('config.json', '{ "verify": ', 'S4').code, 2, 'unreadable configuration turns every gate off');
    // Another state folder could hold a forged review: moving it is the user's call, either way.
    r = write('config.local.json', JSON.stringify({ state: { dir: '/tmp/elsewhere' } }), 'S10');
    assert.equal(r.code, 2);
    assert.match(r.stderr, /state\.dir/);
    assert.equal(write('config.json', JSON.stringify({ verify: { test: 'npm test' }, contract: { frozen: ['tests/acceptance/**'] } }), 'S5').code, 0, 'tightening and other keys are free');
    assert.equal(bash(dir, 'echo {} > .kaizen/config.local.json', { session_id: 'S6' }).code, 2);
    assert.equal(bash(dir, 'x="$(rm .kaizen/config.local.json)"', { session_id: 'S7' }).code, 2, 'a substitution inside double quotes runs');
    assert.equal(bash(dir, 'echo `rm .kaizen/config.local.json`', { session_id: 'S8' }).code, 2, 'backticks run');
    assert.equal(bash(dir, "git commit -m 'never $(rm .kaizen/config.local.json)'", { session_id: 'S9' }).code, 0, 'single quotes run nothing');
  } finally {
    cleanup(dir);
  }
});

test('second review: the commands the quality gate runs are compared as it runs them; the folder is protected too', () => {
  const dir = kaizenRepo({ 'package.json': JSON.stringify({ scripts: { test: 'vitest run', lint: 'eslint .' } }) });
  let n = 0;
  const write = (content) => hook(GATE, { cwd: dir, session_id: `C${n++}`, tool_name: 'Write', tool_input: { file_path: join(dir, '.kaizen', 'config.json'), content } });
  try {
    for (const cfg of [{ verify: { test: 'true' } }, { verify: { test: '' } }, { verify: { lint: false } }, { gate: { targeted: { test: 'true' } } }, { gate: { budget_seconds: 1 } }, { gate: { timeout_seconds: 1 } }, { gate: { max_age_hours: 0 } }]) {
      const r = write(JSON.stringify(cfg));
      assert.equal(r.code, 2, JSON.stringify(cfg));
    }
    assert.equal(write(JSON.stringify({ verify: { typecheck: 'tsc --noEmit' }, gate: { budget_seconds: 1200 } })).code, 0, 'a check added, a budget raised');
    assert.equal(write('null').code, 0, 'null reads as the defaults, as loadConfig reads it');
    for (const c of ['rm -rf .kaizen', 'mv .kaizen /tmp/kaizen-away', 'rm -r .kaizen/']) assert.equal(bash(dir, c, { session_id: `B${n++}` }).code, 2, c);
    assert.equal(bash(dir, 'rm -rf .kaizen/state/cache', { session_id: `B${n++}` }).code, 0, 'not the configuration');
  } finally {
    cleanup(dir);
  }
});

test('final review: the folder each command runs in — cd, pushd, git -C', () => {
  const dir = kaizenRepo();
  let n = 0;
  try {
    for (const c of ["cd tasks && sed -i '/Rounding/d' todo.md", 'pushd tasks && rm todo.md', 'git -C tasks checkout todo.md', `cd .kaizen && echo '{"weakening":{"enabled":false}}' > config.json`]) {
      assert.equal(bash(dir, c, { session_id: `D${n++}` }).code, 2, c);
    }
    assert.equal(bash(dir, '(cd tasks && cat todo.md) && rm todo.md', { session_id: `D${n++}` }).code, 0, 'the subshell is over: todo.md is not tasks/todo.md');
  } finally {
    cleanup(dir);
  }
});

test('second review: /kaizen:constraints opens CONSTRAINTS.md, not the spec nor the tasks', () => {
  const dir = kaizenRepo();
  try {
    expand(dir, 'kaizen:constraints');
    assert.equal(edit(dir, 'CONSTRAINTS.md', '≥ 80%', '≥ 85%').code, 0);
    assert.equal(edit(dir, 'SPEC.md', 'exact to the cent', 'x').code, 2);
    assert.equal(bash(dir, 'rm tasks/todo.md').code, 2);
  } finally {
    cleanup(dir);
  }
});

test('hook: bypass mode refuses, configuration turns it off or extends it, outside Kaizen and on errors it lets through', () => {
  const dir = kaizenRepo({ 'tests/acceptance/cart.feature': 'Scenario: totals\n  Then the total is 10\n' });
  try {
    const bypass = { permission_mode: 'bypassPermissions' };
    assert.equal(edit(dir, 'SPEC.md', 'exact to the cent', 'x', bypass).code, 2);
    const r = edit(dir, 'SPEC.md', 'exact to the cent', 'x', bypass);
    assert.equal(r.code, 2, 'never an ask in bypass mode');
    assert.match(r.stderr, /bypass/);
    assert.equal(edit(dir, 'tests/acceptance/cart.feature', 'is 10', 'is 9').code, 0);
    writeFiles(dir, { '.kaizen/config.json': { contract: { frozen: ['tests/acceptance/**'] } } });
    assert.deepEqual(loadConfig(dir).contract.frozen, ['tests/acceptance/**']);
    assert.equal(edit(dir, 'tests/acceptance/cart.feature', 'is 10', 'is 9').code, 2);
    writeFiles(dir, { '.kaizen/config.json': { contract: { enabled: false } } });
    assert.equal(edit(dir, 'SPEC.md', 'exact to the cent', 'x').code, 0);
    assert.equal(spawnSync(process.execPath, [GATE], { input: 'not json', encoding: 'utf8' }).status, 0);
  } finally {
    cleanup(dir);
  }
  const plain = tempRepo({ 'SPEC.md': SPEC });
  try {
    assert.equal(edit(plain, 'SPEC.md', 'exact to the cent', 'x').code, 0, 'not a Kaizen repository');
  } finally {
    cleanup(plain);
  }
});
