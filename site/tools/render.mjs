#!/usr/bin/env node
/**
 * Dev-only, run by hand when the shader or the brand changes (CI never runs it): renders the ink
 * stills shown without WebGL or with reduced motion, and the Open Graph image, from the site's own
 * code, in headless Chromium.
 *
 *   node site/tools/render.mjs --modules <dir with node_modules/playwright-core>
 *
 * Writes site/src/ink-landscape.webp, site/src/ink-portrait.webp and site/src/og.png.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { sealSvg } from '../build.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.join(HERE, '..');
const SRC = path.join(SITE, 'src');

const mi = process.argv.indexOf('--modules');
if (mi === -1 || !process.argv[mi + 1]) {
  console.error('usage: node site/tools/render.mjs --modules <dir>');
  process.exit(2);
}
const { chromium } = createRequire(path.join(path.resolve(process.argv[mi + 1]), 'noop.js'))('playwright-core');

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.webp': 'image/webp', '.png': 'image/png', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  const file = path.resolve(SITE, '.' + decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!file.startsWith(SITE + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const base = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist'] });
try {
  // The ink stills: the shader at one moment, encoded by the browser as WebP.
  for (const [name, w, h] of [['ink-landscape', 1600, 1000], ['ink-portrait', 780, 1400]]) {
    const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
    await page.goto(`${base}/tools/still.html`);
    const data = await page.evaluate(() => window.renderStill());
    if (!data?.startsWith('data:image/webp')) throw new Error(`${name}: WebGL or WebP encoding unavailable (${String(data).slice(0, 40)})`);
    fs.writeFileSync(path.join(SRC, `${name}.webp`), Buffer.from(data.split(',')[1], 'base64'));
    await page.close();
  }

  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
  await page.goto(`${base}/tools/og.html`);
  await page.evaluate((seal) => {
    document.querySelector('.og__seal').innerHTML = seal;
  }, sealSvg());
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SRC, 'og.png') });
  await page.close();
} finally {
  await browser.close();
  server.close();
}
for (const f of ['ink-landscape.webp', 'ink-portrait.webp', 'og.png']) console.log(`${f} ${(fs.statSync(path.join(SRC, f)).size / 1024).toFixed(0)} KB`);
