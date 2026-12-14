/**
 * Sumi-nagashi: ink floating on water, drawn by one hand-written WebGL 1 fragment shader.
 * Concentric rings from two drops, bent by a slow flow field; one ring carries the vermilion.
 * startInk(canvas, opts) → { setScroll(p), setPointer(x, y), renderOnce(t), stop() } or null if WebGL is missing.
 */

const VERT = `
attribute vec2 a;
void main() { gl_Position = vec4(a, 0.0, 1.0); }
`;

const FRAG = `
precision highp float;
uniform vec2 uRes;
uniform float uTime;
uniform vec2 uPtr;     // pointer, -1..1, eased
uniform float uScroll; // 0 at the top of the hero, 1 when it has left
uniform float uPortrait;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) { v += a * noise(p); p = p * 2.03 + vec2(1.7, 9.2); a *= 0.5; }
  return v;
}

void main() {
  vec2 frag = gl_FragCoord.xy;
  vec2 uv = frag / uRes;
  vec2 p = (frag - 0.5 * uRes) / uRes.y;
  float aspect = uRes.x / uRes.y;
  float t = uTime * 0.018;

  // Where the ink was dropped: to the right of the copy on a wide screen, under it on a tall one.
  vec2 c1 = mix(vec2(aspect * 0.2, 0.04), vec2(0.06, -0.3), uPortrait) + uPtr * 0.035;
  vec2 c2 = c1 + mix(vec2(0.3, -0.27), vec2(-0.2, -0.16), uPortrait);

  // The water moves: a domain-warped flow, slow.
  vec2 q = vec2(fbm(p * 1.1 + t), fbm(p * 1.1 - t + 4.1));
  vec2 w = vec2(fbm(p * 1.5 + 2.0 * q + vec2(1.7, 9.2) + t * 0.6), fbm(p * 1.5 + 2.0 * q + vec2(8.3, 2.8) - t * 0.5));
  vec2 warp = (w - 0.5) * (0.5 + 0.12 * uScroll) + uPtr * 0.02 * (q.x - 0.5);

  float d1 = length(p - c1 + warp);
  float d2 = length(p - c2 + warp * 1.25) * 1.35;
  // Rings spread as the page scrolls: the ink keeps diffusing.
  float freq = 92.0 * (1.0 - 0.28 * uScroll);
  float phase1 = d1 * freq - uTime * 0.16;
  float phase2 = d2 * freq - uTime * 0.16 + 1.7;
  float band1 = 0.5 + 0.5 * sin(phase1);
  float band2 = 0.5 + 0.5 * sin(phase2);
  // The nearer drop wins; where they meet the rings press against each other.
  float k = smoothstep(-0.05, 0.05, d2 - d1);
  float band = mix(band2, band1, k);
  float idx = mix(floor(phase2 / 6.2832), floor(phase1 / 6.2832), step(0.5, k));
  float dd = mix(d2, d1, k);

  // Thin, broken ink lines; each ring its own strength, as each touch of the brush on the water.
  float edge = 0.74 + 0.2 * fbm(p * 6.0 + q * 3.0);
  float ink = smoothstep(edge, 0.99, band);
  ink *= 0.5 + 0.5 * fbm(p * 4.0 - q * 2.0 + t);
  ink *= 0.35 + 0.65 * hash(vec2(idx, step(0.5, k)));
  // A faint cloud where the ink first spread.
  ink = max(ink, 0.12 * (1.0 - smoothstep(0.02, 0.5, dd)) * fbm(p * 3.0 + q));
  // Ink stays near the drops and leaves the copy on washi.
  ink *= 1.0 - smoothstep(0.18, mix(0.95, 0.62, uPortrait), dd);
  float calm = mix(smoothstep(0.4, 0.68, uv.x), 1.0 - smoothstep(0.28, 0.5, uv.y), uPortrait);
  ink *= mix(0.08, 1.0, calm);
  ink *= 1.0 - 0.55 * uScroll;

  vec3 washi = vec3(0.949, 0.929, 0.890);
  vec3 sumi = vec3(0.11, 0.102, 0.094);
  vec3 shu = vec3(0.72, 0.227, 0.118);
  // One ring, the sixth from the first drop, carries the vermilion.
  float red = (1.0 - step(0.5, abs(idx - 6.0))) * k;
  ink = max(ink, red * smoothstep(edge, 0.99, band) * 0.9 * (1.0 - smoothstep(0.18, 0.95, dd)) * mix(0.08, 1.0, calm));
  vec3 col = mix(sumi, shu, red * 0.9);
  float grain = (hash(frag * 0.7 + fract(uTime)) - 0.5) * 0.018;
  vec3 outc = mix(washi, col, ink * 0.78) + grain;
  gl_FragColor = vec4(outc, 1.0);
}
`;

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader compile failed');
  return s;
}

export function startInk(canvas, { scale = 0.55, animate = true, preserve = false, onLost } = {}) {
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
  const u = Object.fromEntries(['uRes', 'uTime', 'uPtr', 'uScroll', 'uPortrait'].map((n) => [n, gl.getUniformLocation(prog, n)]));

  let scroll = 0;
  const ptr = { x: 0, y: 0, tx: 0, ty: 0 };
  let raf = 0;
  let running = false;
  let lost = false;
  const t0 = performance.now();

  function resize() {
    const r = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(r.width * dpr * scale));
    const h = Math.max(1, Math.round(r.height * dpr * scale));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    gl.viewport(0, 0, w, h);
  }

  function draw(time) {
    if (lost) return;
    ptr.x += (ptr.tx - ptr.x) * 0.04;
    ptr.y += (ptr.ty - ptr.y) * 0.04;
    gl.uniform2f(u.uRes, canvas.width, canvas.height);
    gl.uniform1f(u.uTime, time);
    gl.uniform2f(u.uPtr, ptr.x, ptr.y);
    gl.uniform1f(u.uScroll, scroll);
    gl.uniform1f(u.uPortrait, canvas.height > canvas.width ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  const loop = (now) => {
    draw(40 + (now - t0) / 1000);
    raf = requestAnimationFrame(loop);
  };

  const ro = new ResizeObserver(() => {
    resize();
    if (!running) draw(40);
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
      raf = requestAnimationFrame(loop);
    },
    pause() {
      running = false;
      cancelAnimationFrame(raf);
    },
    setScroll(p) {
      // Below the hero p stays at 1: no redraw, so scrolling the rest of the page costs nothing.
      if (p === scroll) return;
      scroll = p;
      if (!running) draw(40);
    },
    setPointer(x, y) {
      ptr.tx = x;
      ptr.ty = y;
    },
    renderOnce(time = 40) {
      resize();
      draw(time);
    },
    stop() {
      api.pause();
      ro.disconnect();
    },
  };
  if (animate) api.play();
  else draw(40);
  return api;
}
