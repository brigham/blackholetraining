// Drawing primitives, palette, easing and the shared space background.
import {createCanvas, GlobalFonts} from '@napi-rs/canvas';
import {W, H} from './timeline.js';

const FONT_DIR = '/Library/Fonts';
for (const [file, alias] of [
  ['SF-Pro-Display-Bold.otf', 'Display Bold'],
  ['SF-Pro-Display-Semibold.otf', 'Display Semibold'],
  ['SF-Pro-Display-Regular.otf', 'Display'],
  ['SF-Pro-Display-Light.otf', 'Display Light'],
  ['SF-Pro-Display-Heavy.otf', 'Display Heavy'],
  ['SF-Pro-Rounded-Bold.otf', 'Rounded Bold'],
  ['SF-Pro-Rounded-Heavy.otf', 'Rounded Heavy'],
]) {
  GlobalFonts.registerFromPath(`${FONT_DIR}/${file}`, alias);
}
for (const f of ['InputMono-Medium.ttf', 'InputMono-Regular.ttf']) {
  for (const dir of [`${process.env.HOME}/Library/Fonts`, FONT_DIR]) {
    try { GlobalFonts.registerFromPath(`${dir}/${f}`, 'Mono'); break; } catch { /* try next */ }
  }
}

export const C = {
  bg: '#05060f',
  ink: '#eef0fa',
  dim: '#8a90ab',
  faint: '#3a4063',
  cell: '#0f1330',
  cellEdge: 'rgba(150,170,255,0.28)',
  p1: '#4da3ff', p1Hi: '#9fd0ff', p1Lo: '#1d4fa8',
  p2: '#ff8a3d', p2Hi: '#ffc79c', p2Lo: '#a8431a',
  gold: '#ffd166',
  good: '#5ee0a0',
  bad: '#ff5470',
  hole: '#ffb46b',
  violet: '#8b6cff',
};

// ---------- math / easing ----------
export const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
export const lerp = (a, b, t) => a + (b - a) * t;
export const easeOut = (t) => 1 - (1 - clamp(t)) ** 3;
export const easeIn = (t) => clamp(t) ** 3;
export const easeInOut = (t) => { t = clamp(t); return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2; };
export const easeBack = (t) => { t = clamp(t); const c = 1.9; return 1 + (c + 1) * (t - 1) ** 3 + c * (t - 1) ** 2; };
export const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
/** Fade in over [a, a+fi], hold, fade out over [b-fo, b]. */
export const env = (t, a, b, fi = 0.4, fo = 0.4) => Math.min(smooth(a, a + fi, t), 1 - smooth(b - fo, b, t));

/** Deterministic PRNG. */
export function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export function fmt(n) { return Math.round(n).toLocaleString('en-US'); }

// ---------- background ----------
let starLayer;
function buildStars() {
  const cw = W + 400, ch = H + 400;
  const c = createCanvas(cw, ch);
  const g = c.getContext('2d');
  const r = rng(7);
  // nebula haze
  for (const [x, y, rad, col] of [
    [0.2, 0.3, 700, 'rgba(90,60,200,0.10)'], [0.85, 0.75, 800, 'rgba(255,120,60,0.06)'],
    [0.6, 0.15, 500, 'rgba(60,140,255,0.07)'], [0.1, 0.9, 600, 'rgba(160,60,200,0.06)'],
  ]) {
    const gr = g.createRadialGradient(x * cw, y * ch, 0, x * cw, y * ch, rad);
    gr.addColorStop(0, col); gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr; g.fillRect(0, 0, cw, ch);
  }
  for (let i = 0; i < 1400; i++) {
    const x = r() * cw, y = r() * ch, s = r() ** 3 * 1.8 + 0.3, a = 0.25 + r() * 0.6;
    const tint = r();
    g.fillStyle = tint < 0.1 ? `rgba(255,200,160,${a})` : tint < 0.25 ? `rgba(170,200,255,${a})` : `rgba(235,238,255,${a})`;
    g.beginPath(); g.arc(x, y, s, 0, Math.PI * 2); g.fill();
  }
  return c;
}

/** Continuous starfield; T is global time so it drifts smoothly across scenes. */
export function background(ctx, T) {
  starLayer ??= buildStars();
  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, W, H);
  const ox = -200 + Math.sin(T * 0.02) * 120 - (T * 4) % 1;
  const oy = -200 + Math.cos(T * 0.017) * 90;
  ctx.drawImage(starLayer, ox, oy);
  // vignette
  const v = ctx.createRadialGradient(W / 2, H / 2, H * 0.35, W / 2, H / 2, H * 1.0);
  v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, 'rgba(0,0,0,0.65)');
  ctx.fillStyle = v; ctx.fillRect(0, 0, W, H);
}

// ---------- text ----------
export function text(ctx, str, x, y, o = {}) {
  const {size = 48, font = 'Display Semibold', color = C.ink, align = 'center', base = 'middle',
    alpha = 1, glow = 0, glowColor = color, spacing = 0, maxWidth} = o;
  if (alpha <= 0) return 0;
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.font = `${size}px "${font}"`;
  ctx.textAlign = align; ctx.textBaseline = base;
  if (spacing) ctx.letterSpacing = `${spacing}px`;
  if (glow) { ctx.shadowColor = glowColor; ctx.shadowBlur = glow; }
  ctx.fillStyle = color;
  ctx.fillText(str, x, y, maxWidth);
  const w = ctx.measureText(str).width;
  ctx.restore();
  return w;
}

/** Word-wrapped paragraph; returns height used. */
export function para(ctx, str, x, y, width, o = {}) {
  const {size = 36, lineH = 1.3} = o;
  ctx.save();
  ctx.font = `${size}px "${o.font ?? 'Display'}"`;
  const words = str.split(' ');
  const lines = [];
  let cur = '';
  for (const w of words) {
    const test = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(test).width > width && cur) { lines.push(cur); cur = w; } else cur = test;
  }
  if (cur) lines.push(cur);
  ctx.restore();
  lines.forEach((l, i) => text(ctx, l, x, y + i * size * lineH, {...o, size, base: 'top'}));
  return lines.length * size * lineH;
}

export function rrect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

/** Frosted card. */
export function card(ctx, x, y, w, h, o = {}) {
  const {alpha = 1, stroke = 'rgba(160,175,255,0.22)', fill = 'rgba(16,20,48,0.72)', r = 22, glow} = o;
  if (alpha <= 0) return;
  ctx.save();
  ctx.globalAlpha *= alpha;
  if (glow) { ctx.shadowColor = glow; ctx.shadowBlur = 40; }
  rrect(ctx, x, y, w, h, r);
  ctx.fillStyle = fill; ctx.fill();
  ctx.shadowBlur = 0;
  ctx.lineWidth = 2; ctx.strokeStyle = stroke; ctx.stroke();
  ctx.restore();
}

export function glowDot(ctx, x, y, r, color, alpha = 1) {
  if (alpha <= 0) return;
  ctx.save();
  ctx.globalAlpha *= alpha;
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, color); g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
  ctx.restore();
}

export function line(ctx, x1, y1, x2, y2, color, width = 2, alpha = 1, dash) {
  if (alpha <= 0) return;
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineCap = 'round';
  if (dash) ctx.setLineDash(dash);
  ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
  ctx.restore();
}

/** Scene title chip in the top-left ("TRICK 1 · MINIMAX"). */
export function chip(ctx, label, alpha = 1) {
  if (alpha <= 0) return;
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.font = '26px "Display Semibold"';
  ctx.letterSpacing = '4px';
  const w = ctx.measureText(label).width + 44;
  rrect(ctx, 70, 60, w, 52, 26);
  ctx.fillStyle = 'rgba(20,24,56,0.8)'; ctx.fill();
  ctx.strokeStyle = 'rgba(255,209,102,0.5)'; ctx.lineWidth = 2; ctx.stroke();
  ctx.fillStyle = C.gold; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  ctx.fillText(label, 92, 87);
  ctx.restore();
}

/** Black hole with a lensed accretion disk. `r` is the event-horizon radius. */
export function blackHole(ctx, x, y, r, t, strength = 1) {
  if (strength <= 0) return;
  ctx.save();
  ctx.globalAlpha *= clamp(strength * 1.5);
  const R = r * (0.35 + 0.65 * easeOut(strength));
  const TILT = -0.1;
  // outer glow
  const g = ctx.createRadialGradient(x, y, R * 0.9, x, y, R * 4.5);
  g.addColorStop(0, 'rgba(255,170,90,0.45)');
  g.addColorStop(0.4, 'rgba(180,70,150,0.14)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g; ctx.fillRect(x - R * 5, y - R * 5, R * 10, R * 10);
  // disk band: smooth rings plus orbiting hot spots; back = far (top) half
  const disk = (back) => {
    ctx.save();
    ctx.translate(x, y); ctx.rotate(TILT); ctx.scale(1, 0.24);
    const a0 = back ? Math.PI : 0, a1 = back ? 2 * Math.PI : Math.PI;
    for (let i = 0; i < 9; i++) {
      const k = i / 8;
      const hot = 1 - k;
      ctx.beginPath();
      ctx.arc(0, 0, R * (1.5 + k * 1.4), a0, a1);
      ctx.strokeStyle = `rgba(255,${Math.round(140 + 100 * hot)},${Math.round(70 + 150 * hot * hot)},${0.55 * (1 - k * 0.8)})`;
      ctx.lineWidth = R * 0.2;
      ctx.stroke();
    }
    for (let i = 0; i < 14; i++) {
      const k = (i * 0.37) % 1;
      const rr = R * (1.55 + k * 1.2);
      const w = 2.6 - 1.6 * k; // inner orbits faster
      const a = ((t * w + i * 2.1) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
      const inHalf = back ? a > Math.PI : a < Math.PI;
      if (!inHalf) continue;
      ctx.beginPath();
      ctx.arc(0, 0, rr, a, a + 0.5);
      ctx.strokeStyle = `rgba(255,245,225,${0.5 - 0.3 * k})`;
      ctx.lineWidth = R * 0.1;
      ctx.lineCap = 'round';
      ctx.stroke();
    }
    ctx.restore();
  };
  disk(true);
  // lensed image of the far side of the disk, arching over the horizon
  ctx.save();
  ctx.translate(x, y); ctx.rotate(TILT);
  ctx.shadowColor = '#ffb070'; ctx.shadowBlur = R * 0.4;
  ctx.beginPath();
  ctx.ellipse(0, 0, R * 1.22, R * 1.3, 0, Math.PI * 1.03, Math.PI * 1.97);
  ctx.strokeStyle = 'rgba(255,215,160,0.85)'; ctx.lineWidth = R * 0.22; ctx.stroke();
  ctx.beginPath();
  ctx.ellipse(0, 0, R * 1.16, R * 1.12, 0, Math.PI * 0.08, Math.PI * 0.92);
  ctx.strokeStyle = 'rgba(255,190,130,0.4)'; ctx.lineWidth = R * 0.08; ctx.stroke();
  ctx.restore();
  // photon ring + horizon
  ctx.beginPath(); ctx.arc(x, y, R * 1.03, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(255,240,215,0.9)'; ctx.lineWidth = Math.max(1.5, R * 0.035);
  ctx.shadowColor = '#ffc080'; ctx.shadowBlur = R * 0.5; ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.beginPath(); ctx.arc(x, y, R, 0, Math.PI * 2);
  ctx.fillStyle = '#000'; ctx.fill();
  disk(false);
  ctx.restore();
}

/** Horizontal percentage bar with label. */
export function bar(ctx, x, y, w, h, frac, color, o = {}) {
  const {alpha = 1, track = 'rgba(255,255,255,0.07)'} = o;
  if (alpha <= 0) return;
  ctx.save();
  ctx.globalAlpha *= alpha;
  rrect(ctx, x, y, w, h, h / 2); ctx.fillStyle = track; ctx.fill();
  if (frac > 0) {
    rrect(ctx, x, y, Math.max(h, w * clamp(frac)), h, h / 2);
    const g = ctx.createLinearGradient(x, 0, x + w, 0);
    g.addColorStop(0, color); g.addColorStop(1, o.color2 ?? color);
    ctx.fillStyle = g; ctx.shadowColor = color; ctx.shadowBlur = 18; ctx.fill();
  }
  ctx.restore();
}
