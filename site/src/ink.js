/**
 * Sumi-nagashi: ink floating on water, drawn by one hand-written WebGL 1 fragment shader.
 * Concentric rings from two drops, carried by a slow flow; one ring carries the vermilion.
 *
 * What moves:
 * - always: the rings drift outward (one ring every ~15 s), undulate and the water's flow bends them;
 * - scroll: the bands stretch and are carried downstream, and keep gliding a moment after the scroll stops;
 * - pointer or finger: a short wake of ripples where it passes;
 * - the vermilion ring breathes.
 *
 * startInk(canvas, opts) → { play, pause, setScroll(p, y), setCopyEdge(x), setPointer(x, y), wake(clientX, clientY, speed), renderOnce(t), stop, stats } or null.
 */

const VERT = `
attribute vec2 a;
void main() { gl_Position = vec4(a, 0.0, 1.0); }
`;

const WAKES = 5;

const FRAG = `
precision highp float;
uniform vec2 uRes;
uniform float uTime;
uniform vec2 uPtr;      // pointer, -1..1, eased (fine pointers only)
uniform float uScroll;  // 0 at the top of the hero, 1 when it has left
uniform float uFlow;    // scroll distance in screens, eased: what the water has carried
uniform float uPortrait;
uniform float uCopy;    // right edge of the hero's copy, 0..1 of the width
uniform vec3 uWake[${WAKES}]; // x, y in the shader's p space, strength 0..1

// Called with whole cell coordinates. Phone GPUs fuse (i + 1.0) * k into one operation and round it
// differently from floor(p) * k on the next cell, and the hash below turns that last-bit difference
// into a different value: the noise broke into squares along cell edges on a real phone. Snapping
// the input to the integer grid and keeping it small makes both sides hash the same number.
float hash(vec2 p) {
  p = mod(floor(p + 0.5), 289.0);
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { v += a * noise(p); p = p * 2.03 + vec2(1.7, 9.2); a *= 0.5; }
  return v;
}
// Fewer octaves where the eye cannot tell: the second warp and the fine detail.
float fbm3(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 3; i++) { v += a * noise(p); p = p * 2.03 + vec2(1.7, 9.2); a *= 0.5; }
  return v * 1.0714; // 0.875 → 0.9375, the range of fbm
}
float fbm2(vec2 p) {
  return (0.5 * noise(p) + 0.25 * noise(p * 2.03 + vec2(1.7, 9.2))) * 1.25; // 0.75 → 0.9375
}

void main() {
  vec2 frag = gl_FragCoord.xy;
  vec2 uv = frag / uRes;
  vec2 p = (frag - 0.5 * uRes) / uRes.y;
  float aspect = uRes.x / uRes.y;

  // The water's own time: the flow field changes over ~15-20 s, and scrolling pushes it along.
  float t = uTime * 0.055 + uFlow * 0.35;

  // Downstream: scrolling carries the ink down the page and draws the rings out along the current.
  vec2 s = p;
  s.y += uFlow * 0.22;
  s.y /= 1.0 + 0.85 * uScroll;
  s.x += 0.12 * uScroll * s.y;

  // Where the ink was dropped: to the right of the copy on a wide screen, under it on a tall one.
  vec2 c1 = mix(vec2(aspect * 0.2, 0.04), vec2(0.06, -0.3), uPortrait) + uPtr * 0.035;
  vec2 c2 = c1 + mix(vec2(0.3, -0.27), vec2(-0.2, -0.16), uPortrait);

  // The water moves: a domain-warped flow.
  vec2 q = vec2(fbm(s * 1.1 + t), fbm(s * 1.1 - t + 4.1));
  vec2 w = vec2(fbm3(s * 1.5 + 2.0 * q + vec2(1.7, 9.2) + t * 0.6), fbm3(s * 1.5 + 2.0 * q + vec2(8.3, 2.8) - t * 0.5));
  vec2 warp = (w - 0.5) * (0.5 + 0.15 * uScroll) + uPtr * 0.02 * (q.x - 0.5);

  // The wake: ripples spreading from where the pointer or the finger passed.
  float ripple = 0.0;
  for (int i = 0; i < ${WAKES}; i++) {
    vec3 wk = uWake[i];
    float r = length(p - wk.xy);
    ripple += wk.z * exp(-r * r * 38.0) * sin(r * 70.0 - uTime * 4.2);
  }

  vec2 e1 = s - c1 + warp;
  vec2 e2 = s - c2 + warp * 1.25;
  float d1 = length(e1);
  float d2 = length(e2) * 1.35;
  // The rings undulate: a slow wave round each drop, another along its radius.
  float a1 = atan(e1.y, e1.x + 1e-6); // atan(0, 0) is undefined in GLSL ES
  // The wave round the drop grows with the radius: at full strength on the small inner rings it drew
  // a star (five lobes) and a cross (four), where the ink should stay round.
  d1 += 0.012 * smoothstep(0.0, 0.22, d1) * sin(a1 * 5.0 + uTime * 0.35) + 0.006 * sin(d1 * 26.0 - uTime * 0.5) + 0.012 * ripple;
  d2 += 0.012 * smoothstep(0.0, 0.22, d2) * sin(atan(e2.y, e2.x + 1e-6) * 4.0 - uTime * 0.3) + 0.012 * ripple;

  // Rings spread outward, one every ~15 s; scrolling pushes them further and opens them up.
  float freq = 92.0 * (1.0 - 0.3 * uScroll);
  float drift = uTime * 0.42 + uFlow * 2.4;
  float phase1 = d1 * freq - drift;
  float phase2 = d2 * freq - drift + 1.7;
  float band1 = 0.5 + 0.5 * sin(phase1);
  float band2 = 0.5 + 0.5 * sin(phase2);
  // The nearer drop wins; where they meet the rings press against each other.
  float k = smoothstep(-0.05, 0.05, d2 - d1);
  float band = mix(band2, band1, k);
  float dd = mix(d2, d1, k);

  // Thin, broken ink lines; each ring its own strength, as each touch of the brush on the water.
  float edge = 0.74 + 0.2 * fbm2(s * 6.0 + q * 3.0);
  float line = smoothstep(edge, 0.99, band);
  float ink = line * (0.5 + 0.5 * fbm2(s * 4.0 - q * 2.0 + t));
  ink *= 0.35 + 0.65 * mix(hash(vec2(floor(phase2 / 6.2832), 0.0)), hash(vec2(floor(phase1 / 6.2832), 1.0)), k);
  // A faint cloud where the ink first spread.
  ink = max(ink, 0.12 * (1.0 - smoothstep(0.02, 0.5, dd)) * fbm2(s * 3.0 + q));
  // Ink stays near the drops and leaves the copy on washi.
  float reach = 1.0 - smoothstep(0.18, mix(0.95, 0.62, uPortrait), dd);
  // On a wide screen the ink starts where the copy ends (uCopy, measured by the page), whatever the width.
  float calm = mix(smoothstep(uCopy, uCopy + 0.22, uv.x), 1.0 - smoothstep(0.28, 0.5, uv.y), uPortrait);
  ink *= reach * mix(0.08, 1.0, calm);
  ink *= 1.0 - 0.55 * uScroll;

  vec3 washi = vec3(0.949, 0.929, 0.890);
  vec3 sumi = vec3(0.11, 0.102, 0.094);
  vec3 shu = vec3(0.72, 0.227, 0.118);
  // The vermilion: a band at a fixed distance from the first drop. Each ring takes the colour as it
  // drifts through it and gives it back, so there is always one red ring, never a jump. It breathes.
  // Nearer the drop on a tall screen, where a wide ring would fall off the sides and under the copy.
  float zone = (d1 - mix(0.4, 0.22, uPortrait)) / 0.045;
  float red = k * exp(-zone * zone);
  float breath = 0.62 + 0.38 * sin(uTime * 0.5);
  ink = max(ink, red * line * 0.9 * breath * reach * mix(0.08, 1.0, calm) * (1.0 - 0.55 * uScroll));
  vec3 col = mix(sumi, shu, red * 0.9);
  float grain = (hash(frag * 0.7 + fract(uTime)) - 0.5) * 0.018;
  gl_FragColor = vec4(mix(washi, col, ink * 0.78) + grain, 1.0);
}
`;

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader compile failed');
  return s;
}

/**
 * scale: canvas pixels per CSS pixel before the device pixel ratio, which is capped at 1.5.
 * The ink is soft: drawn at a fraction of the screen's resolution and stretched, it looks the same.
 * When frames come in late (a slow GPU, a phone), the resolution steps down, at most three times.
 */
export function startInk(canvas, { scale, animate = true, preserve = false, onLost } = {}) {
  let gl;
  try {
    gl = canvas.getContext('webgl', { antialias: false, alpha: false, depth: false, stencil: false, preserveDrawingBuffer: preserve, powerPreference: 'low-power' });
  } catch {
    gl = null;
  }
  if (!gl) return null;

  let prog;
  try {
    prog = gl.createProgram();
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) || 'link failed');
  } catch (e) {
    console.warn('ink: shader unavailable, showing the still', e.message);
    return null;
  }
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'a');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const u = Object.fromEntries(['uRes', 'uTime', 'uPtr', 'uScroll', 'uFlow', 'uPortrait', 'uCopy', 'uWake'].map((n) => [n, gl.getUniformLocation(prog, n)]));

  // Phones draw fewer pixels: a small screen held close, and a GPU that also has to scroll the page.
  const small = Math.min(window.innerWidth, window.innerHeight) < 600 || matchMedia('(pointer: coarse)').matches;
  const base = scale ?? (small ? 0.62 : 0.5); // phones: the canvas is stretched ~6x on a dpr-3 screen, low values show square steps on the ring edges
  let quality = 1; // steps down to 0.8, 0.64, 0.51 when frames are slow
  let scroll = 0;
  let flow = 0;
  let flowTarget = 0;
  let copyEdge = 0.42; // the stills' layout; the page sets the real one (setCopyEdge)
  const ptr = { x: 0, y: 0, tx: 0, ty: 0 };
  const wakes = new Float32Array(WAKES * 3);
  let wakeNext = 0;
  let wakeAt = 0;
  let raf = 0;
  let running = false;
  let lost = false;
  let lastTime = 40;
  let lastNow = 0;
  let slowFrames = 0;
  let frames = 0;
  let warm = false; // past the first window since play()
  const t0 = performance.now();

  function resize() {
    const r = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const k = dpr * base * quality;
    const w = Math.max(1, Math.round(r.width * k));
    const h = Math.max(1, Math.round(r.height * k));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    gl.viewport(0, 0, w, h);
  }

  // Easing per second, not per frame: the same glide on a 30, 60 or 120 Hz screen.
  const ease = (k, dt) => 1 - Math.pow(1 - k, dt * 60);

  /** dt: seconds since the previous frame (0 for a still redraw, which eases nothing). */
  function draw(time, dt = 0) {
    if (lost) return;
    lastTime = time;
    ptr.x += (ptr.tx - ptr.x) * ease(0.04, dt);
    ptr.y += (ptr.ty - ptr.y) * ease(0.04, dt);
    // The water keeps moving a little after the scroll stops.
    flow += (flowTarget - flow) * ease(0.05, dt);
    const fade = Math.pow(0.965, dt * 60);
    for (let i = 0; i < WAKES; i++) wakes[i * 3 + 2] *= fade;
    gl.uniform2f(u.uRes, canvas.width, canvas.height);
    gl.uniform1f(u.uTime, time);
    gl.uniform2f(u.uPtr, ptr.x, ptr.y);
    gl.uniform1f(u.uScroll, scroll);
    gl.uniform1f(u.uFlow, flow);
    gl.uniform1f(u.uPortrait, canvas.height > canvas.width ? 1 : 0);
    gl.uniform1f(u.uCopy, copyEdge);
    gl.uniform3fv(u.uWake, wakes);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  const loop = (now) => {
    // Adaptive resolution: half of 45 frames under 25 fps costs one step of resolution. The bar sits
    // below 30 fps so a screen or a battery saver that caps frames at 30 Hz is not taken for a slow
    // GPU, and the first 45 frames after (re)starting are ignored: fonts and images decode then.
    let dt = 1 / 60;
    if (lastNow) {
      dt = Math.min(0.1, (now - lastNow) / 1000);
      frames++;
      if (now - lastNow > 40) slowFrames++;
      if (frames >= 45) {
        if (warm && slowFrames > 22 && quality > (small ? 0.7 : 0.52)) {
          quality *= 0.8;
          resize();
        }
        warm = true;
        frames = 0;
        slowFrames = 0;
      }
    }
    lastNow = now;
    draw(40 + (now - t0) / 1000, dt);
    raf = requestAnimationFrame(loop);
  };

  const ro = new ResizeObserver(() => {
    resize();
    if (!running) draw(lastTime);
  });
  ro.observe(canvas);
  resize();

  // A lost context is not restored: the page falls back to the still for the rest of the visit.
  canvas.addEventListener('webglcontextlost', () => {
    lost = true;
    api.stop();
    onLost?.();
  });

  const api = {
    play() {
      if (running || !animate || lost) return;
      running = true;
      lastNow = 0;
      frames = 0;
      slowFrames = 0;
      warm = false;
      raf = requestAnimationFrame(loop);
    },
    pause() {
      running = false;
      cancelAnimationFrame(raf);
    },
    /** p: hero progress 0..1; screens: page scroll in screen heights (drives the downstream flow). */
    setScroll(p, screens = p) {
      flowTarget = screens;
      if (p === scroll) return;
      scroll = p;
      if (!running) draw(lastTime);
    },
    /** x: where the copy ends, as a fraction of the canvas width; the ink keeps to the right of it. */
    setCopyEdge(x) {
      if (!Number.isFinite(x)) return;
      copyEdge = Math.min(0.9, Math.max(0, x));
      if (!running) draw(lastTime);
    },
    setPointer(x, y) {
      ptr.tx = x;
      ptr.ty = y;
    },
    /** A ripple where the pointer or the finger passes; speed in CSS px per ms sets its strength. */
    wake(clientX, clientY, speed = 1) {
      const now = performance.now();
      if (now - wakeAt < 70) return;
      wakeAt = now;
      const r = canvas.getBoundingClientRect();
      const i = wakeNext;
      wakeNext = (wakeNext + 1) % WAKES;
      wakes[i * 3] = (clientX - r.left - r.width / 2) / r.height;
      wakes[i * 3 + 1] = (r.height / 2 - (clientY - r.top)) / r.height;
      wakes[i * 3 + 2] = Math.min(1, 0.35 + speed * 0.6);
    },
    renderOnce(time = 40) {
      resize();
      draw(time);
    },
    stop() {
      api.pause();
      ro.disconnect();
    },
    stats: () => ({ width: canvas.width, height: canvas.height, quality }),
  };
  if (animate) api.play();
  else draw(40);
  return api;
}
