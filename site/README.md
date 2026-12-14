# dojo website

The GitHub Pages site of this marketplace: <https://lingelo.github.io/dojo/>. Plain HTML, CSS and
JavaScript, no framework, no dependency, nothing loaded from another host.

```bash
node site/build.mjs                 # → site/dist/ (gitignored)
node --test site/tests/*.test.mjs   # facts, links, self-contained output, Japanese strings
```

Preview it under the same base path as Pages (`/dojo/`), for example with any static server mounted on
`site/dist` at `/dojo/`; every asset URL is relative, so `site/dist/index.html` also works from a plain
static server at the root.

## How it is built

- **`build.mjs`** reads the repository and fills `src/index.html`: the plugins in
  `.claude-plugin/marketplace.json`, each `plugin.json` version, Kaizen's skills, commands, agents and
  hook registrations (`hooks/hooks.json`), the one-line role of each step of the loop (the commands'
  `description:` frontmatter), the embedded agent-skills version, commit and license, Slide Studio's
  layouts and themes (`slides.mjs`). A missing value fails the build. It also writes the ensō (one
  brush stroke generated from a fixed seed), the seal and the favicon, and copies
  `media/kaizen/kaizen-presentation.jpg`. `dist/facts.json` lists every figure it read.
- **`src/ink.js`** is the hero's WebGL 1 shader (ink floating on water). The rings drift and undulate
  on their own, scrolling stretches them and carries them downstream, a pointer or a finger leaves a
  wake, and the one vermilion ring breathes. It pauses off screen, caps the pixel ratio at 1.5, draws
  at reduced resolution (lower on phones) and steps the resolution down when frames come in late. It
  only runs when WebGL is available and motion is allowed; otherwise the page shows `src/ink-*.webp`,
  rendered from the same shader.
- **`src/main.js`** runs one `requestAnimationFrame` loop: the ensō draws itself as the loop section is
  scrolled, each step lighting when the ink reaches it; its dry-brush streaks, a layer of their own,
  slide to and fro along the stroke (a CSS transform, so nothing repaints). With `prefers-reduced-motion`, the page is
  static: the stroke whole, every step listed. Without JavaScript, the same.

## Assets made by hand (dev only, never in CI)

Run when the fonts, the shader or the brand change, then commit what they write:

```bash
# in a scratch folder outside the repository: npm i subset-font opentype.js playwright-core
node site/tools/fonts.mjs <ShipporiMincho-Bold.ttf> --modules <scratch>   # src/fonts/*-kanji.woff2, src/seal-glyphs.json
node site/tools/render.mjs --modules <scratch>                            # src/ink-*.webp, src/og.png
```

Fonts: Shippori Mincho and Zen Kaku Gothic New, SIL Open Font License 1.1 (`src/fonts/OFL-*.txt`). The
kanji subset holds only the page's four Japanese strings: 改善 (kaizen), 道場 (dojo), 円相 (ensō),
継続的改善 (continuous improvement).

## Deployment

`.github/workflows/pages.yml`: builds and tests on pull requests, deploys on `main` (and by hand).
One-time setting in the repository: **Settings → Pages → Source: GitHub Actions**.
