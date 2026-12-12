// kaizen doctor: are the guard rails on?
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PLUGIN, REVIEW_GATE, REVIEW_HOOKS, cleanup, cli, gitc, personaReview, tempRepo, writeFiles } from './helpers.mjs';

const check = (r, id) => r.json.checks.find((c) => c.id === id);

function featureRepo(files = {}) {
  const dir = tempRepo({ '.kaizen/config.json': {}, 'app.js': 'a\n', ...files });
  gitc(dir, ['checkout', '-qb', 'feat/x']);
  writeFiles(dir, { 'app.js': 'a\nb\nc\n' });
  gitc(dir, ['commit', '-qam', 'feat: b and c']);
  return dir;
}

const heartbeat = (dir) =>
  spawnSync(process.execPath, [REVIEW_HOOKS, '--heartbeat'], { input: JSON.stringify({ cwd: dir, session_id: 'S1', source: 'startup' }), encoding: 'utf8' });

test('no heartbeat and unreviewed commits: hooks not verified, the branch and its fix reported (AE1)', () => {
  const dir = featureRepo();
  const r = cli(dir, ['doctor', '--json']);
  assert.equal(r.code, 0);
  assert.equal(r.json.status, 'warn');
  assert.equal(check(r, 'hooks').status, 'info');
  assert.match(check(r, 'hooks').evidence, /not verified/);
  assert.equal(check(r, 'review').status, 'warn');
  assert.match(check(r, 'review').evidence, /no review recorded/);
  assert.equal(check(r, 'review').fix, '/kaizen:review');
  assert.match(check(r, 'plugin_declared').fix, /install settings/);
  cleanup(dir);
});

test('inside a skill, no heartbeat means the hooks are off; exit 0 unless --strict (AE8)', () => {
  const dir = featureRepo();
  const r = cli(dir, ['doctor', '--in-skill', '--json']);
  assert.equal(r.code, 0);
  assert.equal(check(r, 'hooks').status, 'warn');
  assert.match(check(r, 'hooks').evidence, /OFF/);
  assert.match(cli(dir, ['doctor', '--in-skill']).stdout, /gates are OFF/);
  assert.equal(cli(dir, ['doctor', '--strict']).code, 1);
  cleanup(dir);
});

test('the SessionStart heartbeat marks the hooks active', () => {
  const dir = featureRepo();
  assert.equal(heartbeat(dir).status, 0);
  const r = cli(dir, ['doctor', '--in-skill', '--json']);
  assert.equal(check(r, 'hooks').status, 'ok');
  cleanup(dir);
});

test('the heartbeat is only written in a Kaizen repo', () => {
  const dir = tempRepo({ 'app.js': 'a\n' });
  heartbeat(dir);
  const r = cli(dir, ['doctor', '--json']);
  assert.equal(check(r, 'hooks').status, 'info');
  cleanup(dir);
});

test('the heartbeat file is protected from direct writes', () => {
  const dir = featureRepo();
  const r = spawnSync(process.execPath, [REVIEW_GATE], {
    input: JSON.stringify({ tool_name: 'Write', tool_input: { file_path: join(dir, '.kaizen', 'state', 'hooks-seen.json') }, cwd: dir }),
    encoding: 'utf8',
  });
  assert.equal(r.status, 2);
  cleanup(dir);
});

test('plugin declared in the versioned settings, all green after a review', () => {
  const dir = featureRepo({
    '.claude/settings.json': {
      extraKnownMarketplaces: { dojo: { source: { source: 'github', repo: 'Lingelo/dojo' } } },
      enabledPlugins: { 'kaizen@dojo': true },
    },
    'package.json': { scripts: { test: 'node -e 0' } },
  });
  heartbeat(dir);
  personaReview(dir);
  const r = cli(dir, ['doctor', '--json']);
  assert.equal(check(r, 'plugin_declared').status, 'ok');
  assert.equal(check(r, 'review').status, 'ok');
  assert.equal(check(r, 'verify').status, 'ok');
  assert.equal(r.json.status, 'ok', JSON.stringify(r.json.checks));
  assert.equal(cli(dir, ['doctor', '--strict']).code, 0);
  cleanup(dir);
});

test('settings enabling the plugin without its marketplace are reported', () => {
  const dir = featureRepo({ '.claude/settings.json': { enabledPlugins: { 'kaizen@dojo': true } } });
  const r = cli(dir, ['doctor', '--json']);
  assert.equal(check(r, 'plugin_declared').status, 'warn');
  assert.match(check(r, 'plugin_declared').evidence, /marketplace "dojo"/);
  cleanup(dir);
});

test('a pushed commit inside the history of the recorded review is not reported', () => {
  const dir = featureRepo();
  const bare = mkdtempSync(join(tmpdir(), 'kaizen-bare-'));
  gitc(bare, ['init', '-q', '--bare']);
  gitc(dir, ['remote', 'add', 'origin', bare], ['push', '-q', 'origin', 'main']);
  personaReview(dir);
  gitc(dir, ['push', '-q', '-u', 'origin', 'feat/x']);
  writeFiles(dir, { 'big.js': Array.from({ length: 120 }, (_, i) => `l${i}`).join('\n') });
  gitc(dir, ['add', '-A'], ['commit', '-qm', 'feat: more']);
  personaReview(dir); // a new review of the larger branch
  const r = cli(dir, ['doctor', '--json']);
  assert.equal(check(r, 'pushed'), undefined, JSON.stringify(r.json.checks));
  cleanup(dir);
  cleanup(bare);
});

test('a branch already pushed without a review is reported', () => {
  const dir = featureRepo();
  const bare = mkdtempSync(join(tmpdir(), 'kaizen-bare-'));
  gitc(bare, ['init', '-q', '--bare']);
  gitc(dir, ['remote', 'add', 'origin', bare], ['push', '-q', 'origin', 'main'], ['push', '-q', '-u', 'origin', 'feat/x']);
  const r = cli(dir, ['doctor', '--json']);
  assert.equal(check(r, 'pushed').status, 'warn');
  assert.match(check(r, 'pushed').evidence, /pushed without a recorded review/);
  cleanup(dir);
  cleanup(bare);
});

// --- agent-skills (Addy Osmani's workflow, embedded in Kaizen) ------------------------------------------

const AS = (...lines) => lines.join('\n') + '\n';
const settings = (plugins) => ({ extraKnownMarketplaces: { dojo: {} }, enabledPlugins: plugins });

test('agent_skills: embedded → ok with the files Kaizen reads; also enabled on its own → warn (loaded twice)', () => {
  const home = mkdtempSync(join(tmpdir(), 'kaizen-home-'));
  const dir = tempRepo({
    '.kaizen/config.json': {},
    'SPEC.md': AS('# Spec: X', '', '## Objective', 'x'),
    'tasks/todo.md': AS('# Tasks', '', '## Task 1: A', '', '**Acceptance criteria:**', '- [x] a', '', '## Task 2: B', '', '**Acceptance criteria:**', '- [ ] b'),
  });
  let c = check(cli(dir, ['doctor', '--json'], { env: { CLAUDE_CONFIG_DIR: home } }), 'agent_skills');
  assert.equal(c.status, 'ok');
  assert.match(c.evidence, /^embedded \(addyosmani\/agent-skills@[0-9a-f]{7}\); Kaizen reads SPEC\.md, tasks\/todo\.md \(1\/2 tasks done\)/);
  writeFiles(dir, { '.claude/settings.json': settings({ 'kaizen@dojo': true, 'agent-skills@dojo': true }) });
  c = check(cli(dir, ['doctor', '--json'], { env: { CLAUDE_CONFIG_DIR: home } }), 'agent_skills');
  assert.equal(c.status, 'warn');
  assert.match(c.evidence, /agent-skills@dojo is enabled too/);
  assert.match(c.fix, /disable agent-skills@dojo/);
  for (const d of [dir, home]) cleanup(d);
});

test('agent_skills: CONSTRAINTS.md without a wired floor guard → warn with the reference; wired in CI or a git hook → ok', () => {
  const home = mkdtempSync(join(tmpdir(), 'kaizen-home-'));
  const env = { CLAUDE_CONFIG_DIR: home };
  const dir = tempRepo({ '.kaizen/config.json': {}, 'CONSTRAINTS.md': AS('# Constraints', '', '## Floor', '- No new suppression comments') });
  let c = check(cli(dir, ['doctor', '--json'], { env }), 'floor_guard');
  assert.equal(c.status, 'warn');
  assert.match(c.evidence, /CONSTRAINTS\.md has a floor but no floor guard runs/);
  assert.match(c.fix, /\/kaizen:constraints/);
  writeFiles(dir, { '.github/workflows/ci.yml': 'jobs:\n  floor:\n    steps:\n      - run: node scripts/floor-guard.mjs --base origin/main\n' });
  c = check(cli(dir, ['doctor', '--json'], { env }), 'floor_guard');
  assert.equal(c.status, 'ok');
  assert.match(c.evidence, /\.github\/workflows\/ci\.yml/);
  const hooked = tempRepo({ '.kaizen/config.json': {}, 'CONSTRAINTS.md': AS('# Constraints'), '.githooks/pre-commit': '#!/bin/sh\nnode tools/floor-guard.mjs || exit 1\n' });
  assert.equal(check(cli(hooked, ['doctor', '--json'], { env }), 'floor_guard').status, 'ok');
  cleanup(dir);
  cleanup(hooked);
  cleanup(home);
});

test('doctor: the frozen contract and no-weakening gates — wired, configured, and what is frozen', async () => {
  const { doctor } = await import('../scripts/doctor.mjs');
  const spec = '# Spec\n\n## Success Criteria\n- Totals exact\n- Errors shown\n';
  const dir = featureRepo({ 'SPEC.md': spec });
  let r = cli(dir, ['doctor', '--json']);
  assert.equal(check(r, 'contract').status, 'ok');
  assert.match(check(r, 'contract').evidence, /SPEC\.md \(2 criteria\)/);
  assert.equal(check(r, 'weakening').status, 'ok');
  assert.match(check(r, 'weakening').evidence, /git commit/);
  // Wiring missing from hooks.json: the gate would be off without a word otherwise.
  const hooks = JSON.parse(readFileSync(join(PLUGIN, 'hooks', 'hooks.json'), 'utf8'));
  hooks.hooks.Stop = hooks.hooks.Stop.map((g) => ({ ...g, hooks: g.hooks.filter((h) => !/weakening-gate/.test(h.command)) }));
  hooks.hooks.UserPromptExpansion = [];
  const broken = doctor(dir, { hooks });
  assert.equal(broken.checks.find((c) => c.id === 'contract').status, 'warn');
  assert.match(broken.checks.find((c) => c.id === 'contract').evidence, /--phase/);
  assert.equal(broken.checks.find((c) => c.id === 'weakening').status, 'warn');
  assert.match(broken.checks.find((c) => c.id === 'weakening').evidence, /--stop/);
  // Turned off by configuration: said, not a warning.
  writeFiles(dir, { '.kaizen/config.json': { contract: { enabled: false }, weakening: { enabled: false } } });
  r = cli(dir, ['doctor', '--json']);
  assert.equal(check(r, 'contract').status, 'info');
  assert.match(check(r, 'contract').evidence, /contract\.enabled: false/);
  assert.equal(check(r, 'weakening').status, 'info');
  // The CLI shows what is frozen, and the user can open it for the repository.
  writeFiles(dir, { '.kaizen/config.json': {} });
  const st = cli(dir, ['contract', 'status']);
  assert.deepEqual(st.json.files, [{ file: 'SPEC.md', kind: 'spec', criteria: 2 }]);
  assert.equal(st.json.repository, null);
  assert.equal(cli(dir, ['contract', 'open']).json.phase, 'open');
  assert.match(check(cli(dir, ['doctor', '--json']), 'contract').evidence, /open for the repository/);
  assert.equal(cli(dir, ['contract', 'close']).json.phase, 'frozen');
  assert.notEqual(cli(dir, ['contract', 'nope']).code, 0);
  cleanup(dir);
});
