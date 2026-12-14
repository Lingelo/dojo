#!/usr/bin/env node
/**
 * Dev-only, run once by hand (CI never runs it): cuts the site's kanji font and the seal's glyph
 * outlines from Shippori Mincho Bold (SIL OFL 1.1, https://github.com/fontdasu/ShipporiMincho).
 *
 *   node site/tools/fonts.mjs <ShipporiMincho-Bold.ttf> --modules <dir with node_modules>
 *
 * <dir> holds `subset-font` and `opentype.js` (npm i subset-font opentype.js in a scratch folder).
 * Writes site/src/fonts/shippori-mincho-700-kanji.woff2 (the page's only Japanese strings, a few KB)
 * and site/src/seal-glyphs.json (the outlines of 道 and 場, drawn as paths in the seal and favicon).
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, '..', 'src');
// Every Japanese string on the page: 改善 kaizen, 道場 dojo, 円相 ensō, 継続的改善 continuous improvement.
export const KANJI = '改善道場円相継続的';

const args = process.argv.slice(2);
const ttf = args.find((a) => !a.startsWith('--'));
const mi = args.indexOf('--modules');
if (!ttf || mi === -1 || !args[mi + 1]) {
  console.error('usage: node site/tools/fonts.mjs <ShipporiMincho-Bold.ttf> --modules <dir>');
  process.exit(2);
}
const req = createRequire(path.join(path.resolve(args[mi + 1]), 'noop.js'));
const subsetFont = req('subset-font');
const opentype = req('opentype.js');

const buf = fs.readFileSync(ttf);
const font = opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
for (const ch of KANJI) {
  if (font.charToGlyphIndex(ch) === 0) throw new Error(`${ch} is not in ${ttf}`);
}

const woff2 = await subsetFont(buf, KANJI, { targetFormat: 'woff2' });
fs.mkdirSync(path.join(SRC, 'fonts'), { recursive: true });
fs.writeFileSync(path.join(SRC, 'fonts', 'shippori-mincho-700-kanji.woff2'), woff2);

// Outlines in a 1000-unit em box, y down, origin top-left of the em square.
const em = font.unitsPerEm;
const ascender = font.ascender;
const glyphs = {};
for (const ch of '道場') {
  const g = font.charToGlyph(ch);
  const p = g.getPath(0, ascender * (1000 / em), 1000);
  const b = p.getBoundingBox();
  glyphs[ch] = { d: p.toPathData(1), bbox: [b.x1, b.y1, b.x2, b.y2].map((v) => Math.round(v)) };
}
fs.writeFileSync(path.join(SRC, 'seal-glyphs.json'), JSON.stringify({ font: 'Shippori Mincho Bold (SIL OFL 1.1)', em: 1000, glyphs }, null, 1) + '\n');
console.log(`kanji woff2 ${woff2.length} B (${KANJI}), seal glyphs ${Object.keys(glyphs).join('')}`);
