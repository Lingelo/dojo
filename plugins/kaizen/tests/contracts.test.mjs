// Plugin contracts: everything the skills and the docs promise must exist, and nothing may drift.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { parseFrontmatter } from '../scripts/lib.mjs';
import { PLUGIN } from './helpers.mjs';

const ROOT = join(PLUGIN, '..', '..');
const AGENT_SKILLS = join(PLUGIN, 'agent-skills');
const skills = readdirSync(join(PLUGIN, 'skills')).filter((d) => statSync(join(PLUGIN, 'skills', d)).isDirectory());

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    // agent-skills/ is the embedded upstream copy, never edited here.
    if (['node_modules', '.git', 'fixtures', 'agent-skills'].includes(e.name)) continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) walk(full, out);
    else if (e.name.endsWith('.md')) out.push(full);
  }
  return out;
}
const docs = walk(PLUGIN).map((f) => ({ file: relative(PLUGIN, f).split('\\').join('/'), text: readFileSync(f, 'utf8') }));

const commands = readdirSync(join(PLUGIN, 'commands')).map((f) => f.replace(/\.md$/, ''));

test('four skills of its own, agent-skills embedded: its skills loaded, its personas as Kaizen agents', async () => {
  assert.deepEqual([...skills].sort(), ['learn', 'metrics', 'setup', 'watch']);
  const manifest = JSON.parse(readFileSync(join(PLUGIN, '.claude-plugin/plugin.json'), 'utf8'));
  assert.deepEqual(manifest.skills, ['./skills', './agent-skills/skills']);
  assert.ok(existsSync(join(AGENT_SKILLS, '.agent-skills-source')), 'the embedded copy records its source');
  const asSkills = readdirSync(join(AGENT_SKILLS, 'skills'));
  assert.deepEqual(skills.filter((s) => asSkills.includes(s)), [], 'no Kaizen skill shadows one of agent-skills');
  const { expectedAgents } = await import('../scripts/aliases.mjs');
  const want = expectedAgents();
  assert.deepEqual(readdirSync(join(PLUGIN, 'agents')).sort(), Object.keys(want).sort(), 'run node plugins/kaizen/scripts/aliases.mjs');
  for (const [f, text] of Object.entries(want)) assert.equal(readFileSync(join(PLUGIN, 'agents', f), 'utf8').replace(/\r\n/g, '\n'), text, `agents/${f} differs — run node plugins/kaizen/scripts/aliases.mjs`);
  assert.ok(want['code-reviewer.md'], 'the code-reviewer persona the review hook records');
});

test('every persona runs on a model Kaizen chose: Opus for the review, the security and the accessibility audits, Sonnet for the inventories', async () => {
  const { PERSONA_RUNTIME, withFields } = await import('../scripts/aliases.mjs');
  const { FORK } = await import('../scripts/aliases.mjs');
  const agents = readdirSync(join(PLUGIN, 'agents')).filter((f) => f.endsWith('.md'));
  assert.deepEqual(agents.map((f) => f.slice(0, -3)).filter((a) => a !== FORK.agent).sort(), Object.keys(PERSONA_RUNTIME).sort(), 'a new agent-skills persona needs its line in PERSONA_RUNTIME (scripts/aliases.mjs)');
  for (const f of agents) {
    const { data, error } = parseFrontmatter(readFileSync(join(PLUGIN, 'agents', f), 'utf8').replace(/\r\n/g, '\n'));
    assert.equal(error, null, `agents/${f}: ${error}`);
    assert.ok(['opus', 'sonnet'].includes(data.model), `agents/${f}: model ${data.model}`);
    if (data.effort !== undefined) assert.ok(['low', 'medium', 'high', 'xhigh', 'max'].includes(data.effort), `agents/${f}: effort ${data.effort}`);
    assert.equal(data.name, f.slice(0, -3));
  }
  assert.deepEqual(PERSONA_RUNTIME['code-reviewer'], { model: 'opus', effort: 'medium' });
  assert.deepEqual(PERSONA_RUNTIME['security-auditor'], { model: 'opus', effort: 'high' });
  assert.deepEqual(PERSONA_RUNTIME['test-engineer'], { model: 'sonnet', effort: 'medium' });
  assert.deepEqual(PERSONA_RUNTIME['web-performance-auditor'], { model: 'sonnet', effort: 'low' });
  assert.deepEqual(PERSONA_RUNTIME['accessibility-auditor'], { model: 'opus', effort: 'medium' });
  assert.deepEqual(FORK.runtime, { model: 'sonnet', effort: 'medium' });
  // An upstream field of the same name is replaced, a new one goes last, the body is untouched.
  assert.equal(withFields('---\nname: x\nmodel: inherit\n---\nbody\n', { model: 'opus', effort: 'high' }), '---\nname: x\nmodel: opus\neffort: high\n---\nbody\n');
  assert.equal(withFields('no frontmatter\n', { model: 'opus' }), 'no frontmatter\n');
  // A new agent-skills command gets a phase, so that `status` names the session to open for it.
  const { PHASES } = await import('../scripts/lib.mjs');
  assert.deepEqual(commands.filter((c) => !Object.values(PHASES).flat().includes(c)), [], 'a new command needs its phase in PHASES (scripts/lib.mjs)');
  // Commands keep the session's model: a `model:` there would last one turn and break the cache twice.
  for (const c of commands) assert.doesNotMatch(readFileSync(join(PLUGIN, 'commands', `${c}.md`), 'utf8').split(/\n---\r?\n/)[0], /^model:/m, `commands/${c}.md: no model in a command`);
});

test('/kaizen:build-fork: agent-skills\' /build forked on Kaizen\'s Sonnet agent, in the foreground, no model in the command', () => {
  const text = readFileSync(join(PLUGIN, 'commands', 'build-fork.md'), 'utf8').replace(/\r\n/g, '\n');
  const { data, error } = parseFrontmatter(text);
  assert.equal(error, null);
  assert.equal(data.context, 'fork');
  assert.equal(data.agent, 'kaizen:fork-builder');
  assert.equal(String(data.background), 'false', 'waits for the result in the turn, with the full tool set');
  assert.equal(String(data['disable-model-invocation']), 'true');
  assert.equal(data.model, undefined);
  assert.match(text, /default mode only: the next pending task/);
  const upstream = readFileSync(join(AGENT_SKILLS, '.claude', 'commands', 'build.md'), 'utf8').replace(/\r\n/g, '\n');
  const upstreamBody = upstream.slice(upstream.indexOf('\n---\n', 4) + 5).replace(/agent-skills:/g, 'kaizen:').trim();
  assert.ok(text.includes(upstreamBody), 'agent-skills\' /build follows, unmodified but for the prefix');
  const agent = parseFrontmatter(readFileSync(join(PLUGIN, 'agents', 'fork-builder.md'), 'utf8').replace(/\r\n/g, '\n')).data;
  assert.deepEqual([agent.name, agent.model, agent.effort], ['fork-builder', 'sonnet', 'medium']);
});

test('agent-skills\' commands under Kaizen\'s prefix: exact copies, one per command, never shadowing a skill', async () => {
  const { expected } = await import('../scripts/aliases.mjs');
  const want = expected();
  assert.deepEqual([...commands].sort(), Object.keys(want).map((f) => f.replace(/\.md$/, '')).sort(), 'run node plugins/kaizen/scripts/aliases.mjs');
  for (const [f, text] of Object.entries(want)) assert.equal(readFileSync(join(PLUGIN, 'commands', f), 'utf8').replace(/\r\n/g, '\n'), text, `commands/${f} differs from agent-skills' — run node plugins/kaizen/scripts/aliases.mjs`);
  for (const c of ['spec', 'plan', 'build', 'test', 'review', 'ship']) assert.ok(commands.includes(c), `/kaizen:${c}`);
  assert.deepEqual(commands.filter((c) => skills.includes(c)), []);
});

test('every skill: complete frontmatter, and agent-skills\' anatomy (when, process, rationalizations, red flags, verification)', () => {
  for (const s of skills) {
    // A Windows checkout may turn line endings into CRLF.
    const text = readFileSync(join(PLUGIN, 'skills', s, 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
    const { data, error } = parseFrontmatter(text);
    assert.equal(error, null, `${s}: ${error}`);
    assert.equal(data.name, s, `${s}: name`);
    for (const k of ['description', 'allowed-tools']) assert.ok(data[k], `${s}: ${k} missing`);
    assert.ok(data.description.length >= 120 && data.description.length <= 1024, `${s}: description of ${data.description.length} characters (120 to 1024)`);
    assert.match(data.description, /\bUse (it |only )?(when|for|after)\b/i, `${s}: the description must say when to use it`);
    for (const h of ['## Overview', '## When to Use', '## Process', '## Common Rationalizations', '## Red Flags', '## Verification']) assert.ok(text.includes(h), `${s}: section "${h}" missing`);
    assert.match(text, /\| Excuse \| Reality \|\n\|---\|---\|\n(\|[^\n]+\|\n){3,}/, `${s}: at least three rationalizations`);
    assert.match(text.split('## Verification')[1], /- \[ \] /, `${s}: verification as a checklist`);
  }
});

test('every file cited through ${CLAUDE_PLUGIN_ROOT} exists', () => {
  const missing = [];
  for (const { file, text } of docs) {
    for (const m of text.matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/([\w./-]+[\w/])/g)) if (!existsSync(join(PLUGIN, m[1].replace(/\/$/, '')))) missing.push(`${file} → ${m[1]}`);
  }
  assert.deepEqual(missing, []);
});

test('every /kaizen:<name> names a command or skill, every kaizen:<name> a skill or agent, and nothing points to agent-skills:', () => {
  const asSkills = readdirSync(join(AGENT_SKILLS, 'skills'));
  const agents = readdirSync(join(PLUGIN, 'agents')).map((f) => f.replace(/\.md$/, ''));
  const bad = [];
  const sources = [...docs, { file: 'README(root)', text: readFileSync(join(ROOT, 'README.md'), 'utf8') }];
  for (const f of readdirSync(join(PLUGIN, 'scripts'))) sources.push({ file: `scripts/${f}`, text: readFileSync(join(PLUGIN, 'scripts', f), 'utf8') });
  for (const { file, text } of sources) {
    // Names may hold digits (/kaizen:a11y).
    for (const m of text.matchAll(/(?<![\w-])\/kaizen:([a-z][a-z0-9-]*)/g)) if (!skills.includes(m[1]) && !commands.includes(m[1]) && !asSkills.includes(m[1])) bad.push(`${file} → /kaizen:${m[1]}`);
    for (const m of text.matchAll(/(?<![\w./-])kaizen:([a-z][a-z0-9-]*)/g)) if (!skills.includes(m[1]) && !asSkills.includes(m[1]) && !agents.includes(m[1]) && !commands.includes(m[1])) bad.push(`${file} → kaizen:${m[1]}`);
    // agent-skills is embedded: its skills and personas are kaizen:<name>, not agent-skills:<name>.
    if (!/^scripts\/(aliases|review-state|doctor)\.mjs$/.test(file)) for (const m of text.matchAll(/(?<![\w./-])\/?agent-skills:([a-z][a-z0-9-]*)/g)) bad.push(`${file} → ${m[0]}`);
  }
  assert.deepEqual(bad, []);
});

test('every CLI command cited in the docs and skills exists', () => {
  const cli = readFileSync(join(PLUGIN, 'scripts/kaizen.mjs'), 'utf8');
  const cases = new Set([...cli.matchAll(/case '([a-z-]+)':/g)].map((m) => m[1]));
  const bad = [];
  for (const { file, text } of docs) {
    for (const m of text.matchAll(/node "?\$K"? ([a-z-]+)/g)) if (!cases.has(m[1])) bad.push(`${file} → ${m[1]}`);
  }
  assert.deepEqual(bad, []);
});

test('hooks.json points to existing scripts, with quoted paths', () => {
  const hooks = JSON.parse(readFileSync(join(PLUGIN, 'hooks/hooks.json'), 'utf8'));
  for (const entries of Object.values(hooks.hooks)) {
    for (const e of entries) {
      for (const h of e.hooks) {
        const m = /"\$\{CLAUDE_PLUGIN_ROOT\}\/([^"]+)"/.exec(h.command);
        assert.ok(m, `unquoted command: ${h.command}`);
        assert.ok(existsSync(join(PLUGIN, m[1])), m[1]);
      }
    }
  }
});

test('the plugin is registered in the marketplace, agent-skills only inside it, and documented', () => {
  const market = JSON.parse(readFileSync(join(ROOT, '.claude-plugin/marketplace.json'), 'utf8'));
  assert.equal(market.plugins.find((p) => p.name === 'kaizen')?.source, './plugins/kaizen');
  assert.equal(market.plugins.find((p) => p.name === 'agent-skills'), undefined, 'embedded in Kaizen, not a plugin of its own');
  const manifest = JSON.parse(readFileSync(join(PLUGIN, '.claude-plugin/plugin.json'), 'utf8'));
  for (const k of ['name', 'version', 'description', 'author']) assert.ok(manifest[k], k);
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  const readme = readFileSync(join(PLUGIN, 'README.md'), 'utf8');
  for (const s of [...skills, ...commands]) assert.ok(readme.includes(`/kaizen:${s}`), `README: /kaizen:${s} not documented`);
});

test('the README reference lists every CLI command and every hook', () => {
  const source = readFileSync(join(PLUGIN, 'scripts/kaizen.mjs'), 'utf8');
  const main = source.slice(source.indexOf('const [cmd, sub] = positional;'));
  const commands = [...main.matchAll(/^ {4}case '([a-z-]+)':/gm)].map((m) => m[1]);
  const readme = readFileSync(join(PLUGIN, 'README.md'), 'utf8');
  assert.deepEqual(commands.filter((c) => !new RegExp(`node \\$K ${c}(\\s|$)`, 'm').test(readme)), [], 'CLI commands missing from the README');
  const hooks = JSON.parse(readFileSync(join(PLUGIN, 'hooks/hooks.json'), 'utf8')).hooks;
  for (const [event, entries] of Object.entries(hooks)) {
    assert.ok(readme.includes(event), `README: ${event} hook not documented`);
    for (const e of entries) for (const h of e.hooks) assert.ok(readme.includes(h.command.match(/scripts\/([\w-]+\.mjs)/)[1]), `README: ${h.command} not documented`);
  }
});

test('documentation: one guide per skill, every page indexed, valid relative links', () => {
  const guides = readdirSync(join(PLUGIN, 'docs', 'guides')).map((f) => f.replace(/\.md$/, ''));
  // One guide per skill, plus the guides of a way of running Kaizen that no skill covers (named here).
  const TASK_GUIDES = ['headless', 'forge'];
  assert.deepEqual([...guides].sort(), [...skills, ...TASK_GUIDES].sort(), 'docs/guides/ holds exactly one guide per skill, plus the task guides');
  const index = readFileSync(join(PLUGIN, 'docs', 'README.md'), 'utf8');
  for (const f of walk(join(PLUGIN, 'docs'))) {
    const r = relative(join(PLUGIN, 'docs'), f).split('\\').join('/');
    if (r !== 'README.md') assert.ok(index.includes(`(${r})`), `docs/README.md: ${r} not listed`);
  }
  const broken = [];
  for (const f of [...walk(join(PLUGIN, 'docs')), join(PLUGIN, 'README.md'), join(PLUGIN, 'CHANGELOG.md')]) {
    const text = readFileSync(f, 'utf8').replace(/```[\s\S]*?```/g, '');
    for (const m of text.matchAll(/\]\(([^)#\s]+)(#[^)]*)?\)/g)) {
      if (/^(https?:|mailto:)/.test(m[1])) continue;
      if (!existsSync(join(f, '..', m[1]))) broken.push(`${relative(PLUGIN, f)} → ${m[1]}`);
    }
  }
  assert.deepEqual(broken, []);
});

test('documentation: every #anchor link points to an existing heading', () => {
  // GitHub heading slugs: lower case, backticks and asterisks dropped, punctuation removed, spaces → dashes.
  const slug = (h) => h.trim().toLowerCase().replace(/[`*]/g, '').replace(/[^\p{L}\p{N}_\- ]/gu, '').replace(/ /g, '-');
  const anchorsOf = (file) => {
    const seen = {};
    const out = new Set();
    for (const m of readFileSync(file, 'utf8').replace(/```[\s\S]*?```/g, '').matchAll(/^#{1,6}\s+(.*)$/gm)) {
      const s = slug(m[1]);
      out.add(seen[s] ? `${s}-${seen[s]}` : s);
      seen[s] = (seen[s] || 0) + 1;
    }
    return out;
  };
  const broken = [];
  for (const f of [...walk(join(PLUGIN, 'docs')), join(PLUGIN, 'README.md')]) {
    const text = readFileSync(f, 'utf8').replace(/```[\s\S]*?```/g, '');
    for (const m of text.matchAll(/\]\(([^)#\s]*)#([^)\s]+)\)/g)) {
      const target = m[1] ? join(f, '..', m[1]) : f;
      if (!target.endsWith('.md') || !existsSync(target)) continue;
      if (!anchorsOf(target).has(m[2])) broken.push(`${relative(PLUGIN, f)} → ${m[1]}#${m[2]}`);
    }
  }
  assert.deepEqual(broken, []);
});

test('every configuration key the code reads is documented', () => {
  const lib = readFileSync(join(PLUGIN, 'scripts', 'lib.mjs'), 'utf8');
  const start = lib.indexOf('export const DEFAULT_CONFIG');
  const keys = [...lib.slice(start, lib.indexOf('\n};', start)).matchAll(/^ {2}([a-z_]+):/gm)].map((m) => m[1]);
  assert.ok(keys.length >= 7, keys.join(', '));
  const conf = readFileSync(join(PLUGIN, 'docs', 'reference', 'configuration.md'), 'utf8');
  for (const k of keys) assert.ok(conf.includes(`\`${k}\``), `configuration.md: ${k} not documented`);
});

test('no plugin deliverable contains an absolute path or an obvious secret', () => {
  for (const { file, text } of docs) {
    assert.doesNotMatch(text, /\/home\/user\/|\/Users\/[a-z]+\//, `${file}: absolute path`);
    assert.doesNotMatch(text, /(ghp_|sk-ant-|AKIA)[A-Za-z0-9]{12,}/, `${file}: secret`);
  }
});
