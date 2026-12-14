#!/usr/bin/env node
/**
 * Builds the dojo website into site/dist/ — zero dependencies, Node ≥ 18.
 *
 *   node site/build.mjs [--out <dir>]
 *
 * Every figure on the page is read from the repository at build time (facts()): the plugins in the
 * marketplace, their versions, Kaizen's skills, commands, agents and hook registrations, the embedded
 * agent-skills version and commit, Slide Studio's layouts and themes. The steps of the loop take their
 * one-line role from the commands' own frontmatter. Nothing is fetched from the network.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.resolve(HERE, '..');
const SRC = path.join(HERE, 'src');
export const SITE_URL = 'https://lingelo.github.io/dojo/';
const GH = 'https://github.com/Lingelo/dojo';
const LOOP = ['spec', 'plan', 'build', 'test', 'review', 'ship'];

/* ------------------------------------------------------------------ facts */

const readJson = (...p) => JSON.parse(fs.readFileSync(path.join(REPO, ...p), 'utf8'));
const readText = (...p) => fs.readFileSync(path.join(REPO, ...p), 'utf8');
const list = (dir, pred) => fs.readdirSync(path.join(REPO, dir), { withFileTypes: true }).filter(pred).map((d) => d.name).sort();
const isMd = (d) => d.isFile() && d.name.endsWith('.md');
const isDir = (d) => d.isDirectory();

/** The `description:` line of a Markdown file's YAML frontmatter. */
export function frontmatterDescription(text, file) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const line = m && /^description:[ \t]*(.*)$/m.exec(m[1]);
  const value = line?.[1].trim();
  if (!value) throw new Error(`no one-line description in the frontmatter of ${file}`);
  // Block (`>-`, `|`) or quoted multi-line values would reach the page truncated: refuse them rather than guess.
  if (/^[>|]/.test(value)) throw new Error(`${file}: block-style description is not supported, use one line`);
  if (/^['"]/.test(value) && !/^(['"]).*\1$/.test(value)) throw new Error(`${file}: the quoted description does not close on its line`);
  const lines = m[1].split(/\r?\n/);
  const next = lines[lines.findIndex((l) => l.startsWith('description:')) + 1];
  if (next !== undefined && /^[ \t]+\S/.test(next)) throw new Error(`${file}: the description continues on the next line, use one line`);
  return value.replace(/^(['"])(.*)\1$/, '$2');
}

export async function facts() {
  const market = readJson('.claude-plugin', 'marketplace.json');
  const plugins = market.plugins.map((p) => {
    const manifest = readJson(p.source, '.claude-plugin', 'plugin.json');
    return { name: p.name, version: manifest.version, description: p.description };
  });
  const byName = Object.fromEntries(plugins.map((p) => [p.name, p]));
  for (const name of ['kaizen', 'motion-studio', 'slide-studio']) {
    if (!byName[name]) throw new Error(`${name} is not in .claude-plugin/marketplace.json`);
  }

  const K = 'plugins/kaizen';
  const ownSkills = list(`${K}/skills`, isDir).filter((d) => fs.existsSync(path.join(REPO, K, 'skills', d, 'SKILL.md')));
  const agentSkills = list(`${K}/agent-skills/skills`, isDir).filter((d) => fs.existsSync(path.join(REPO, K, 'agent-skills', 'skills', d, 'SKILL.md')));
  const commands = list(`${K}/commands`, isMd).map((f) => f.replace(/\.md$/, ''));
  const agents = list(`${K}/agents`, isMd);
  const personas = agents.filter((f) => /from agent-skills' [\w-]+ persona/.test(readText(K, 'agents', f)));
  const hooks = readJson(K, 'hooks', 'hooks.json').hooks;
  const hookRegistrations = Object.values(hooks).flat().reduce((n, group) => n + (group.hooks?.length ?? 0), 0);

  const steps = LOOP.map((name) => {
    if (!commands.includes(name)) throw new Error(`/kaizen:${name} is not in ${K}/commands/`);
    const file = `${K}/commands/${name}.md`;
    return { name, command: `/kaizen:${name}`, role: frontmatterDescription(readText(file), file) };
  });

  const as = readJson(K, 'agent-skills', 'plugin.json');
  const source = readText(K, 'agent-skills', '.agent-skills-source');
  const sha = /^sha:\s*([0-9a-f]{7,40})\s*$/m.exec(source)?.[1];
  const repo = /^repository:\s*(\S+)\s*$/m.exec(source)?.[1];
  const license = readText(K, 'agent-skills', 'LICENSE');
  const licenseName = license.split('\n')[0].trim();
  const copyright = /^Copyright .+$/m.exec(license)?.[0]?.trim();
  if (!sha || !repo || !copyright) throw new Error('agent-skills: sha, repository or copyright not found');

  const slides = await import(pathToFileURL(path.join(REPO, 'plugins/slide-studio/scripts/slides.mjs')).href);

  return {
    marketplace: { name: market.name, plugins: plugins.length },
    kaizen: {
      version: byName.kaizen.version,
      ownSkills: ownSkills.length,
      ownSkillNames: ownSkills,
      agentSkills: agentSkills.length,
      skills: ownSkills.length + agentSkills.length,
      commands: commands.length,
      agents: agents.length,
      personas: personas.length,
      hookRegistrations,
      steps,
    },
    agentSkills: {
      version: as.version,
      author: typeof as.author === 'object' ? as.author.name : as.author,
      repo: repo.replace(/\.git$/, ''),
      sha: sha.slice(0, 7),
      license: as.license,
      licenseName,
      copyright,
    },
    motion: { version: byName['motion-studio'].version, description: byName['motion-studio'].description },
    slides: {
      version: byName['slide-studio'].version,
      description: byName['slide-studio'].description,
      layouts: Object.keys(slides.LAYOUTS).length,
      themes: slides.THEMES,
    },
  };
}

/* ------------------------------------------------------------------ the ensō */

// A seeded PRNG so the brush is the same on every build.
function prng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}
const f1 = (n) => (Math.round(n * 10) / 10).toString();

/**
 * The ensō: one brush stroke drawn clockwise from just right of the top to just left of it, leaving
 * the opening at the top. Angles are clock angles (0 = top, clockwise), in degrees.
 */
export const ENSO = { cx: 500, cy: 500, r: 330, from: 22, to: 338, lead: 5, width: 50 };

function clockPoint(a, r = ENSO.r) {
  const t = (a * Math.PI) / 180;
  return [ENSO.cx + r * Math.sin(t), ENSO.cy - r * Math.cos(t)];
}

/** Where along the mask (0–1) the brush reaches clock angle a. */
export function ensoProgressAt(a) {
  return (a - (ENSO.from - ENSO.lead)) / (ENSO.to - ENSO.from + ENSO.lead + 2);
}

export function stepAngles(n = LOOP.length) {
  return Array.from({ length: n }, (_, i) => ENSO.from + ((i + 0.62) / n) * (ENSO.to - ENSO.from));
}

export function ensoSvg(steps) {
  const rnd = prng(20261214);
  const N = 360;
  const span = ENSO.to - ENSO.from;
  const wob = [rnd() * 6, rnd() * 6, rnd() * 6];
  const outer = [];
  const inner = [];
  // Heavy where the brush lands, thinning and drying out towards the end.
  const pressAt = (t) => (t < 0.05 ? 1.28 - 2.4 * t : 1.16 - 0.7 * Math.pow((t - 0.05) / 0.95, 1.5));
  // The radius breathes a little: a hand, not a compass.
  const radiusAt = (t) => ENSO.r + 7 * Math.sin(t * 5.3 + wob[2]) + 3 * Math.sin(t * 17);
  // Slow, smooth roughness along each edge, plus a fine tremor that grows as the ink dries.
  const edge = (t, phase) => 2.6 * Math.sin(t * 61 + phase) + 1.6 * Math.sin(t * 143 + phase * 2) + 1.1 * Math.sin(t * 287 + phase * 3);
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    const a = ENSO.from + t * span;
    const wobble = 0.07 * Math.sin(t * 13 + wob[0]) + 0.04 * Math.sin(t * 31 + wob[1]);
    const w = ENSO.width * (pressAt(t) + wobble);
    const rr = radiusAt(t);
    const dry = t > 0.6 ? (t - 0.6) * 2.5 : 0;
    const jo = edge(t, wob[0]) * (0.6 + dry) + (rnd() - 0.5) * (1.2 + 5 * dry);
    const ji = edge(t, wob[1] + 2) * (0.6 + dry) + (rnd() - 0.5) * (1.2 + 5 * dry);
    outer.push(clockPoint(a, rr + w / 2 + jo));
    inner.push(clockPoint(a, rr - w / 2 + ji));
  }
  // The landing: a rounded cap before the first sample, drawn from the inner edge round to the outer.
  const cap = [];
  const w0 = ENSO.width * pressAt(0);
  for (let k = 1; k < 14; k++) {
    const phi = Math.PI * (k / 14);
    const a = ENSO.from - Math.sin(phi) * 4.2;
    cap.push(clockPoint(a, radiusAt(0) - Math.cos(phi) * w0 * 0.5));
  }
  const pts = [...outer, ...inner.reverse(), ...cap];
  const brush = 'M' + pts.map(([x, y]) => `${f1(x)} ${f1(y)}`).join('L') + 'Z';

  // Bristle tracks across the whole stroke, denser and longer where the ink runs out (kasure).
  const streaks = [];
  for (let k = 0; k < 11; k++) {
    const o = -0.42 + (0.84 * k) / 10 + (rnd() - 0.5) * 0.05;
    const from = 0.3 + rnd() * 0.45;
    const seg = [];
    for (let i = 0; i <= 90; i++) {
      const t = from + (1 - from) * (i / 90);
      seg.push(clockPoint(ENSO.from + t * span, radiusAt(t) + o * ENSO.width * pressAt(t)));
    }
    const d = 'M' + seg.map(([x, y]) => `${f1(x)} ${f1(y)}`).join('L');
    const dashes = Array.from({ length: 6 }, (_, j) => Math.round(j % 2 ? 4 + rnd() * 26 : 10 + rnd() * 60));
    // --dash is the pattern's period: the streaks slide along the stroke by exactly one period per
    // cycle, so the loop never jumps; each at its own pace, 9 to 17 s.
    streaks.push(`<path d="${d}" stroke-width="${f1(0.7 + rnd() * 1.4)}" stroke-dasharray="${dashes.join(' ')}" opacity="${(0.45 + rnd() * 0.4).toFixed(2)}"/>`);
  }

  // The mask path follows the centreline, from a little before the landing to the end.
  const [mx0, my0] = clockPoint(ENSO.from - ENSO.lead);
  const [mx1, my1] = clockPoint(ENSO.to + 2);
  const big = ENSO.to + 2 - (ENSO.from - ENSO.lead) > 180 ? 1 : 0;
  const maskD = `M${f1(mx0)} ${f1(my0)}A${ENSO.r} ${ENSO.r} 0 ${big} 1 ${f1(mx1)} ${f1(my1)}`;

  const angles = stepAngles(steps.length);
  const marks = steps
    .map((s, i) => {
      const a = angles[i];
      const [x, y] = clockPoint(a);
      const [lx, ly] = clockPoint(a, ENSO.r + 84);
      const anchor = a < 160 && a > 20 ? 'start' : a > 200 ? 'end' : 'middle';
      const p = ensoProgressAt(a).toFixed(4);
      return (
        `<g class="enso__step is-lit" data-at="${p}">` +
        `<circle class="enso__dot" cx="${f1(x)}" cy="${f1(y)}" r="13"/>` +
        `<text class="enso__label" x="${f1(lx)}" y="${f1(ly + 12)}" text-anchor="${anchor}">${s.name}</text>` +
        `</g>`
      );
    })
    .join('');

  const [gx, gy] = clockPoint(0, ENSO.r + 4);
  const mask = (id) =>
    `<defs><mask id="${id}" maskUnits="userSpaceOnUse" x="-40" y="40" width="1080" height="920"><path class="enso__reveal" d="${maskD}" fill="none" stroke="#fff" stroke-width="${ENSO.width * 2.4}" pathLength="1" stroke-dasharray="1 1" stroke-dashoffset="0"/></mask></defs>`;
  // Three layers: the brush, the dry-brush streaks, the steps. The brush and the steps only repaint
  // while the stroke is being drawn. The streaks turn slowly about the centre, so they slide along the
  // stroke: a transform the compositor moves without repainting anything (animating their dashes
  // instead repainted the SVG every frame).
  const svg = (cls, body) => `<svg class="enso__svg${cls}" viewBox="-40 40 1080 920" aria-hidden="true" focusable="false">\n${body}\n</svg>`;
  return [
    svg('', `${mask('enso-mask')}
<circle class="enso__ghost" cx="${ENSO.cx}" cy="${ENSO.cy}" r="${ENSO.r}" fill="none"/>
<g mask="url(#enso-mask)"><path class="enso__ink" d="${brush}"/></g>`),
    svg(' enso__svg--kasure', `${mask('enso-mask-kasure')}
<g mask="url(#enso-mask-kasure)"><g class="enso__kasure" fill="none">${streaks.join('')}</g></g>`),
    svg(' enso__svg--marks', `${marks}
<g class="enso__gap is-lit" data-at="${ensoProgressAt(ENSO.to + 2).toFixed(4)}"><text x="${f1(gx)}" y="${f1(gy - 26)}" text-anchor="middle">you merge</text><path d="M${f1(gx)} ${f1(gy - 10)}v28" /></g>`),
  ].join('\n');
}

/* ------------------------------------------------------------------ the seal */

export function sealSvg({ cls = 'seal', title = null, standalone = false } = {}) {
  const g = JSON.parse(fs.readFileSync(path.join(SRC, 'seal-glyphs.json'), 'utf8')).glyphs;
  // A tall vermilion seal, 道 over 場, white glyphs cut out of the red.
  const W = 1000;
  const H = 1860;
  const cell = (ch, top) => {
    const [x1, y1, x2, y2] = g[ch].bbox;
    const s = Math.min(760 / (x2 - x1), 780 / (y2 - y1));
    const tx = (W - (x2 - x1) * s) / 2 - x1 * s;
    const ty = top + (860 - (y2 - y1) * s) / 2 - y1 * s;
    return `<path transform="translate(${f1(tx)} ${f1(ty)}) scale(${s.toFixed(4)})" d="${g[ch].d}"/>`;
  };
  const label = title ? `role="img" aria-label="${title}"` : 'aria-hidden="true" focusable="false"';
  // Standalone (the favicon): square canvas, the seal centred in it.
  const open = standalone
    ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-(H - W) / 2} 0 ${H} ${H}">`
    : `<svg class="${cls}" viewBox="0 0 ${W} ${H}" ${label}>`;
  return `${open}<rect x="18" y="18" width="${W - 36}" height="${H - 36}" rx="70" fill="#b83a1e"/><g fill="#f6f1e7">${cell('道', 80)}${cell('場', 920)}</g></svg>`;
}

const faviconSvg = () => sealSvg({ standalone: true });

/* ------------------------------------------------------------------ template */

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function render(template, values) {
  // {{key}} is escaped, {{{key}}} is raw HTML; braces must balance.
  const out = template.replace(/\{\{\{\s*([\w.]+)\s*\}\}\}|\{\{\s*([\w.]+)\s*\}\}/g, (_, rawKey, escKey) => {
    const raw = rawKey !== undefined;
    const key = raw ? rawKey : escKey;
    const v = key.split('.').reduce((o, k) => (o == null ? undefined : o[k]), values);
    if (v === undefined || v === null) throw new Error(`template: no value for {{${key}}}`);
    return raw ? String(v) : esc(v);
  });
  if (/\{\{|\}\}/.test(out)) throw new Error('template: an unresolved {{…}} is left');
  return out;
}

/**
 * The output folder is wiped before each build: refuse anything that is not empty, missing, or a
 * previous build (it holds facts.json), and never the repository or one of its parents.
 */
export const BUILD_MARKER = '.dojo-site-build';

export function assertSafeOut(outDir) {
  const out = path.resolve(outDir);
  const rel = path.relative(out, REPO);
  const outside = rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel);
  if (!outside) throw new Error(`--out ${out} is the repository or contains it`);
  if (!fs.existsSync(out)) return;
  if (!fs.statSync(out).isDirectory()) throw new Error(`--out ${out} is a file`);
  const entries = fs.readdirSync(out);
  if (entries.length && !entries.includes(BUILD_MARKER)) throw new Error(`--out ${out} is not empty and is not a previous build`);
}

export async function build(outDir = path.join(HERE, 'dist')) {
  const f = await facts();
  const stepsHtml = f.kaizen.steps
    .map(
      (s, i) =>
        `<li class="steps__item" data-step="${i}"><span class="steps__n">${String(i + 1).padStart(2, '0')}</span><span class="steps__body"><span class="steps__name">${esc(s.name)}</span> <code class="steps__cmd">${esc(s.command)}</code><span class="steps__role">${esc(s.role.replace(/[.!?]?$/, '.'))}</span></span></li>`,
    )
    .join('\n');
  const values = {
    ...f,
    site: { url: SITE_URL, gh: GH, ogImage: `${SITE_URL}og.png` },
    kaizen: { ...f.kaizen, ownSkillList: f.kaizen.ownSkillNames.join(', ') },
    slides: { ...f.slides, themeList: f.slides.themes.join(' · ') },
    agentSkills: { ...f.agentSkills, repoLabel: f.agentSkills.repo.replace(/^https:\/\//, '') },
    html: { steps: stepsHtml, enso: ensoSvg(f.kaizen.steps), seal: sealSvg(), sealLarge: sealSvg({ cls: 'seal seal--stamp' }) },
  };

  // Everything that can fail runs before the old build is removed.
  const page = render(fs.readFileSync(path.join(SRC, 'index.html'), 'utf8'), values);
  const poster = path.join(REPO, 'media', 'kaizen', 'kaizen-presentation.jpg');
  if (!fs.existsSync(poster)) throw new Error(`missing ${path.relative(REPO, poster)}`);

  assertSafeOut(outDir);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(outDir, 'fonts'), { recursive: true });
  fs.mkdirSync(path.join(outDir, 'media'), { recursive: true });
  // Marked first, so a build that stops half-way can still be replaced by the next one.
  fs.writeFileSync(path.join(outDir, BUILD_MARKER), '');

  fs.writeFileSync(path.join(outDir, 'index.html'), page);
  for (const file of ['style.css', 'main.js', 'ink.js', 'og.png', 'ink-landscape.webp', 'ink-portrait.webp']) {
    fs.copyFileSync(path.join(SRC, file), path.join(outDir, file));
  }
  for (const file of fs.readdirSync(path.join(SRC, 'fonts'))) fs.copyFileSync(path.join(SRC, 'fonts', file), path.join(outDir, 'fonts', file));
  // Real media from the repository, copied rather than duplicated in git.
  fs.copyFileSync(poster, path.join(outDir, 'media', 'kaizen-presentation.jpg'));
  fs.writeFileSync(path.join(outDir, 'favicon.svg'), faviconSvg());
  fs.writeFileSync(path.join(outDir, '.nojekyll'), '');
  fs.writeFileSync(path.join(outDir, 'facts.json'), JSON.stringify(f, null, 2) + '\n');
  return { outDir, facts: f };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const i = process.argv.indexOf('--out');
  if (i !== -1 && !process.argv[i + 1]) {
    console.error('usage: node site/build.mjs [--out <dir>]');
    process.exit(2);
  }
  const out = i === -1 ? undefined : path.resolve(process.argv[i + 1]);
  try {
    const { outDir, facts: f } = await build(out);
    const bytes = fs.readdirSync(outDir, { recursive: true }).reduce((n, p) => {
      const s = fs.statSync(path.join(outDir, p));
      return s.isFile() ? n + s.size : n;
    }, 0);
    console.log(
      `built ${path.relative(process.cwd(), outDir) || outDir}: ${(bytes / 1024).toFixed(0)} KB — ` +
        `${f.marketplace.plugins} plugins, Kaizen ${f.kaizen.version} (${f.kaizen.skills} skills, ${f.kaizen.commands} commands, ` +
        `${f.kaizen.agents} agents, ${f.kaizen.hookRegistrations} hook registrations), agent-skills ${f.agentSkills.version} @ ${f.agentSkills.sha}`,
    );
  } catch (e) {
    console.error(`site build failed: ${e.message}`);
    process.exit(1);
  }
}
