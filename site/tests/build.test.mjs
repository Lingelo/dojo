// node --test site/tests/*.test.mjs — the site build: facts read from the repository, a self-contained output.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BUILD_MARKER, REPO, SITE_URL, assertSafeOut, build, ensoProgressAt, ENSO, facts, frontmatterDescription, render, stepAngles } from '../build.mjs';

const out = fs.mkdtempSync(path.join(os.tmpdir(), 'dojo-site-'));
after(() => fs.rmSync(out, { recursive: true, force: true }));
const built = await build(out);
const html = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(out, 'style.css'), 'utf8');
const readJson = (...p) => JSON.parse(fs.readFileSync(path.join(REPO, ...p), 'utf8'));

test('the figures are the repository’s, counted independently', async () => {
  const f = await facts();
  assert.equal(f.marketplace.plugins, readJson('.claude-plugin', 'marketplace.json').plugins.length);
  assert.equal(f.kaizen.version, readJson('plugins', 'kaizen', '.claude-plugin', 'plugin.json').version);
  const hooks = readJson('plugins', 'kaizen', 'hooks', 'hooks.json').hooks;
  let n = 0;
  for (const groups of Object.values(hooks)) for (const g of groups) n += g.hooks.length;
  assert.equal(f.kaizen.hookRegistrations, n);
  assert.equal(f.kaizen.commands, fs.readdirSync(path.join(REPO, 'plugins/kaizen/commands')).filter((x) => x.endsWith('.md')).length);
  assert.equal(f.kaizen.agents, fs.readdirSync(path.join(REPO, 'plugins/kaizen/agents')).filter((x) => x.endsWith('.md')).length);
  assert.ok(f.kaizen.personas < f.kaizen.agents, 'fork-builder is an agent, not one of agent-skills’ personas');
  assert.equal(f.agentSkills.version, readJson('plugins', 'kaizen', 'agent-skills', 'plugin.json').version);
  const source = fs.readFileSync(path.join(REPO, 'plugins/kaizen/agent-skills/.agent-skills-source'), 'utf8');
  assert.ok(source.includes(`sha: ${f.agentSkills.sha}`), 'the short sha is a prefix of the synced commit');
  assert.equal(f.agentSkills.author, 'Addy Osmani');
  const skillDirs = (dir) => fs.readdirSync(path.join(REPO, dir)).filter((d) => fs.existsSync(path.join(REPO, dir, d, 'SKILL.md'))).length;
  assert.equal(f.kaizen.ownSkills, skillDirs('plugins/kaizen/skills'));
  assert.equal(f.kaizen.agentSkills, skillDirs('plugins/kaizen/agent-skills/skills'));
  assert.deepEqual(f.kaizen.steps.map((s) => s.name), ['spec', 'plan', 'build', 'test', 'review', 'ship']);
});

test('the page shows those figures', () => {
  const f = built.facts;
  assert.ok(html.includes(`Kaizen <b>${f.kaizen.version}</b>`));
  assert.ok(html.includes(`<b>${f.kaizen.hookRegistrations}</b> hook registrations`));
  assert.ok(html.includes(`<b>${f.kaizen.commands}</b> commands`));
  assert.ok(html.includes(`agent-skills ${f.agentSkills.version}, commit`));
  assert.ok(html.includes(`<span class="card__big">${f.slides.layouts}</span>`));
  assert.ok(html.includes(`<b>${f.kaizen.ownSkills}</b> skills + agent-skills' <b>${f.kaizen.agentSkills}</b>`));
  assert.ok(html.includes(`skills of its own — ${f.kaizen.ownSkillNames.join(', ')} —`), 'the named skills are the counted ones');
  for (const s of f.kaizen.steps) assert.ok(html.includes(`<code class="steps__cmd">${s.command}</code>`), s.command);
});

test('agent-skills is credited to Addy Osmani, with its upstream, version and license', () => {
  assert.match(html, /The method is Addy&nbsp;Osmani's <a href="https:\/\/github\.com\/addyosmani\/agent-skills">agent-skills<\/a>/);
  assert.ok(html.includes('MIT License</a>, Copyright (c) 2025 Addy Osmani'));
  assert.ok(html.includes('https://github.com/EveryInc/compound-engineering-plugin'), 'Compound Engineering credited too');
});

test('self-contained: every asset is local and exists', () => {
  const refs = [
    ...[...html.matchAll(/<(?:img|script)\b[^>]*\bsrc="([^"]+)"/g)].map((m) => m[1]),
    ...[...html.matchAll(/<link\b[^>]*\brel="(?:stylesheet|preload|icon)"[^>]*\bhref="([^"]+)"/g)].map((m) => m[1]),
    // Inline data: URIs (the washi grain) are dropped first: they hold their own url(#…) references.
    ...[...css.replace(/url\("data:[^"]*"\)/g, '').matchAll(/url\(["']?([^)"']+)["']?\)/g)].map((m) => m[1]),
  ];
  assert.ok(refs.length >= 8, `found ${refs.length} asset references`);
  for (const ref of refs) {
    assert.doesNotMatch(ref, /^(https?:)?\/\//, `external asset: ${ref}`);
    assert.doesNotMatch(ref, /^\//, `root-absolute asset breaks under /dojo/: ${ref}`);
    assert.ok(fs.existsSync(path.join(out, ref)), `missing in the build: ${ref}`);
  }
  assert.ok(fs.existsSync(path.join(out, 'og.png')) && fs.existsSync(path.join(out, '.nojekyll')));
});

test('SEO: one h1, canonical and Open Graph on the Pages URL', () => {
  assert.equal((html.match(/<h1\b/g) ?? []).length, 1);
  assert.ok(html.includes(`<link rel="canonical" href="${SITE_URL}">`));
  assert.ok(html.includes(`<meta property="og:image" content="${SITE_URL}og.png">`));
  assert.match(html, /<html lang="en">/);
  assert.match(html, /<meta name="description" content="[^"]{80,}">/);
});

test('only the four Japanese strings, all inside the kanji subset', () => {
  const allowed = ['継続的改善', '改善', '道場', '円相'];
  const runs = html.match(/[　-鿿]+/g) ?? [];
  assert.ok(runs.length > 0);
  for (const r of runs) assert.ok(allowed.includes(r), `unexpected Japanese string: ${r}`);
  const range = /font-family: "Dojo Kanji";[^}]*unicode-range: ([^;]+);/.exec(css)[1];
  for (const ch of new Set(runs.join(''))) {
    assert.ok(range.includes(`U+${ch.codePointAt(0).toString(16).toUpperCase()}`), `${ch} is not in the subset's unicode-range`);
  }
});

test('no email address, no leftover template syntax', () => {
  for (const file of ['index.html', 'facts.json']) {
    const text = fs.readFileSync(path.join(out, file), 'utf8');
    assert.doesNotMatch(text, /[\w.+-]+@[\w-]+\.[\w.]+/, `${file} contains an email address`);
    assert.doesNotMatch(text, /\{\{|\}\}/);
  }
});

test('the ensō: each step lights in order, before the opening', () => {
  const at = stepAngles().map(ensoProgressAt);
  at.forEach((p, i) => {
    assert.ok(p > 0 && p < 1, `step ${i} at ${p}`);
    if (i) assert.ok(p > at[i - 1]);
  });
  assert.ok(ensoProgressAt(ENSO.to) < 1);
  const marks = [...html.matchAll(/class="enso__step is-lit" data-at="([\d.]+)"/g)].map((m) => Number(m[1]));
  assert.equal(marks.length, 6);
});

test('template and frontmatter helpers fail loudly', () => {
  assert.throws(() => render('{{missing.key}}', {}), /no value for \{\{missing.key\}\}/);
  assert.equal(render('<b>{{a}}</b>{{{b}}}', { a: '<x>', b: '<i>' }), '<b>&lt;x&gt;</b><i>');
  assert.equal(render('{{{a}}} {{ a }}', { a: '<i>' }), '<i> &lt;i&gt;', 'triple braces raw, double escaped');
  assert.equal(frontmatterDescription('---\ndescription: "Quoted — yes"\nx: 1\n---\nbody', 'f'), 'Quoted — yes');
  assert.throws(() => frontmatterDescription('no frontmatter', 'f.md'), /f\.md/);
  assert.throws(() => frontmatterDescription('---\ndescription: >-\n  folded\n---\n', 'g.md'), /block-style/);
  assert.throws(() => frontmatterDescription('---\ndescription:\n  First line\n  second\n---\n', 'h.md'), /one-line/);
  assert.throws(() => frontmatterDescription('---\ndescription: "a long\n  quoted"\n---\n', 'i.md'), /does not close/);
  assert.throws(() => frontmatterDescription('---\ndescription: plain start\n  and more\n---\n', 'j.md'), /next line/);
});

test('the output folder is never the repository, a parent of it, or someone else’s files', () => {
  assert.throws(() => assertSafeOut(REPO), /repository/);
  assert.throws(() => assertSafeOut(path.dirname(REPO)), /repository/);
  const busy = fs.mkdtempSync(path.join(os.tmpdir(), 'dojo-busy-'));
  fs.writeFileSync(path.join(busy, 'keep.txt'), 'x');
  try {
    assert.throws(() => assertSafeOut(busy), /not empty/);
  } finally {
    fs.rmSync(busy, { recursive: true, force: true });
  }
  assert.doesNotThrow(() => assertSafeOut(out), 'a previous build may be replaced');
  // A build that stopped half-way is marked from its first write, so the next one can replace it.
  const half = fs.mkdtempSync(path.join(os.tmpdir(), 'dojo-half-'));
  fs.mkdirSync(path.join(half, 'fonts'));
  fs.writeFileSync(path.join(half, BUILD_MARKER), '');
  try {
    assert.doesNotThrow(() => assertSafeOut(half));
  } finally {
    fs.rmSync(half, { recursive: true, force: true });
  }
});

test('without the script, the loop stays a complete list', () => {
  // The pinned stage and the one-step-at-a-time states only apply once main.js adds .loop-on.
  assert.doesNotMatch(css, /\.js \.(loop|enso|steps)/);
  assert.match(css, /\.loop-on \.loop \{ height: 460svh; \}/);
  const main = fs.readFileSync(path.join(out, 'main.js'), 'utf8');
  assert.match(main, /root\.classList\.add\('loop-on'\)/);
  // Every step is lit and the stroke whole in the markup itself.
  assert.match(html, /stroke-dashoffset="0"/);
  assert.equal((html.match(/class="steps__role"/g) ?? []).length, 6);
});

test('the moving streaks never repaint the ensō', () => {
  // Animating the streaks' dashes repainted the masked SVG every frame (screenshots timed out under a
  // CPU rasterizer). They move as a layer of their own, by transform only, and both masks follow the stroke.
  const keyframes = [...css.matchAll(/@keyframes [\w-]+ \{(.*?)\}\s*\}/gs)].map((m) => m[1]).join('\n');
  assert.doesNotMatch(keyframes, /stroke-|(?<![-\w])(d|r|fill|stroke):/);
  assert.match(html, /class="enso__svg enso__svg--kasure"[^]*?class="enso__kasure"/);
  assert.equal((html.match(/class="enso__reveal"/g) ?? []).length, 2);
  const main = fs.readFileSync(path.join(out, 'main.js'), 'utf8');
  assert.match(main, /querySelectorAll\('\.enso__reveal'\)/);
});
