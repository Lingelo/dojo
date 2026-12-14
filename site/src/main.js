import { startInk } from './ink.js';

const root = document.documentElement;
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const finePointer = matchMedia('(hover: hover) and (pointer: fine)').matches;

const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const range = (v, a, b) => clamp((v - a) / (b - a));

/* ------------------------------------------------------------ one loop for the page */

const subscribers = new Set();
function onFrame(fn) {
  subscribers.add(fn);
}
let lastY = -1;
let lastH = -1;
function frame() {
  const y = window.scrollY;
  const h = window.innerHeight;
  if (y !== lastY || h !== lastH) {
    lastY = y;
    lastH = h;
    subscribers.forEach((fn) => fn(y, h));
  }
  requestAnimationFrame(frame);
}

/* ------------------------------------------------------------ hero ink */

function setupInk() {
  const hero = document.querySelector('.hero');
  const canvas = hero?.querySelector('.hero__ink');
  if (!canvas || !root.classList.contains('gl')) return;
  const fallback = () => root.classList.remove('gl');
  const ink = startInk(canvas, { animate: !reduced, onLost: fallback });
  if (!ink) return fallback();
  root.classList.add('gl-on');

  // Draw only while the hero is on screen and the tab is visible.
  let inView = true;
  const update = () => (inView && !document.hidden ? ink.play() : ink.pause());
  new IntersectionObserver(([e]) => {
    inView = e.isIntersecting;
    update();
  }).observe(hero);
  document.addEventListener('visibilitychange', update);

  // The ink keeps clear of the copy: tell it where the copy ends, at every layout change.
  const body = hero.querySelector('.hero__body');
  if (body) {
    const edge = () => {
      const h = hero.getBoundingClientRect();
      if (h.width > 0) ink.setCopyEdge((body.getBoundingClientRect().right - h.left) / h.width);
    };
    const ro = new ResizeObserver(edge);
    ro.observe(hero);
    ro.observe(body); // the copy can change width without the hero doing so (font size, content)
    edge();
  }

  // Scroll: the hero's progress stretches the bands; the distance scrolled, in screens, carries them downstream.
  onFrame((y, vh) => ink.setScroll(range(y, 0, hero.offsetHeight), y / vh));

  // A wake where the cursor or the finger passes, stronger when it moves fast.
  let last = null;
  const wake = (x, y) => {
    const now = performance.now();
    const speed = last ? Math.hypot(x - last.x, y - last.y) / Math.max(16, now - last.t) : 0.3;
    last = { x, y, t: now };
    ink.wake(x, y, speed);
  };
  hero.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'touch') wake(e.clientX, e.clientY); // a finger goes through the touch events below
    if (finePointer) {
      const r = hero.getBoundingClientRect();
      ink.setPointer(((e.clientX - r.left) / r.width) * 2 - 1, -(((e.clientY - r.top) / r.height) * 2 - 1));
    }
  });
  hero.addEventListener('pointerleave', () => {
    last = null;
    ink.setPointer(0, 0);
  });
  // On touch screens the page takes the gesture for scrolling; touch events still say where the finger is.
  const touch = (e) => e.touches[0] && wake(e.touches[0].clientX, e.touches[0].clientY);
  hero.addEventListener('touchstart', touch, { passive: true });
  hero.addEventListener('touchmove', touch, { passive: true });
  hero.addEventListener('touchend', () => (last = null), { passive: true });
}

/* ------------------------------------------------------------ the loop: the ensō draws itself */

// 0.03–0.84  the brush travels round; each step lights when the ink reaches it
// 0.86–1.00  the stroke is done: the opening (you merge) and the coda show
const BEATS = { draw: [0.03, 0.84], done: 0.86 };

function setupLoop() {
  const section = document.querySelector('#loop');
  if (!section) return;
  const reveals = [...section.querySelectorAll('.enso__reveal')]; // the brush layer and the streaks layer
  const marks = [...section.querySelectorAll('.enso__step')];
  const gap = section.querySelector('.enso__gap');
  const items = [...section.querySelectorAll('.steps__item')];
  const n = section.querySelector('.enso__n');
  const name = section.querySelector('.enso__name');
  const names = items.map((li) => li.querySelector('.steps__name')?.textContent ?? '');
  const at = marks.map((m) => Number(m.dataset.at));
  const gapAt = Number(gap?.dataset.at ?? 1);

  let current = -2;
  let wasDone = null;
  const paint = (m, done) => {
    for (const r of reveals) r.style.strokeDashoffset = String(1 - m);
    let active = 0;
    marks.forEach((mark, i) => {
      const lit = m >= at[i];
      mark.classList.toggle('is-lit', lit);
      if (lit) active = i;
    });
    if (active !== current) {
      current = active;
      items.forEach((li, i) => {
        li.classList.toggle('is-active', i === active);
        li.classList.toggle('is-past', i < active);
      });
      n.textContent = `${String(active + 1).padStart(2, '0')} / ${String(items.length).padStart(2, '0')}`;
      name.textContent = names[active];
    }
    if (done !== wasDone) {
      wasDone = done;
      section.classList.toggle('is-done', done);
      gap?.classList.toggle('is-lit', done || m >= gapAt);
    }
  };

  // Reduced motion: the markup's own state is the still page (whole stroke, every step lit and listed).
  if (reduced) return;

  // Only now does the CSS pin the section and hide the other steps: if anything above failed,
  // the loop stays the plain, complete list it is without JavaScript.
  root.classList.add('loop-on');
  let near = null;
  onFrame((y, vh) => {
    const rect = section.getBoundingClientRect();
    // The streaks only slide while the stage is on screen.
    const isNear = rect.bottom > 0 && rect.top < vh;
    if (isNear !== near) section.classList.toggle('is-near', (near = isNear));
    if (rect.bottom < -vh || rect.top > vh * 2) return;
    const p = clamp(-rect.top / Math.max(1, rect.height - vh));
    paint(range(p, ...BEATS.draw), p >= BEATS.done);
  });
}

/* ------------------------------------------------------------ reveals */

function setupReveals() {
  const targets = document.querySelectorAll('[data-reveal]');
  if (reduced || !('IntersectionObserver' in window)) {
    targets.forEach((el) => el.classList.add('is-in'));
    return;
  }
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        e.target.classList.add('is-in');
        io.unobserve(e.target);
      }
    },
    { rootMargin: '0px 0px -8% 0px' },
  );
  targets.forEach((el) => io.observe(el));
}

/* ------------------------------------------------------------ copy */

function setupCopy() {
  for (const button of document.querySelectorAll('[data-copy]')) {
    const source = document.getElementById(button.dataset.copy);
    const status = button.closest('.install')?.querySelector('.copy__status');
    if (!source) continue;
    let timer = 0;
    button.addEventListener('click', async () => {
      const text = source.textContent.trim();
      let ok = false;
      try {
        await navigator.clipboard.writeText(text);
        ok = true;
      } catch {
        // No clipboard API (insecure context, permissions): select the text so ⌘C / Ctrl+C works.
        const sel = window.getSelection();
        const r = document.createRange();
        r.selectNodeContents(source);
        sel.removeAllRanges();
        sel.addRange(r);
      }
      button.textContent = ok ? 'Copied' : 'Selected';
      if (status) status.textContent = ok ? 'The two commands are in your clipboard.' : 'Selected: press Ctrl+C or ⌘C to copy.';
      clearTimeout(timer);
      timer = setTimeout(() => {
        button.textContent = 'Copy';
        if (status) status.textContent = '';
      }, 2600);
    });
  }
}

/* ------------------------------------------------------------ start */

// The head script releases every reveal if this module never gets here (see index.html).
window.__dojo = true;
for (const step of [setupReveals, setupCopy, setupLoop, setupInk]) {
  try {
    step();
  } catch (e) {
    console.warn(`dojo: ${step.name} failed`, e);
    if (step === setupReveals) root.classList.add('reveal-all');
  }
}
requestAnimationFrame(frame);
