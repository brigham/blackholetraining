import {C, text, clamp, easeBack, easeOut, lerp, bar, fmt} from '../gfx.js';
import {geom, drawBoard, FACTS} from '../board.js';

const ROOT6 = FACTS.root6.moves;
// fill order: corners, then edges, then center, for drama
const ORDER = [0, 15, 20, 1, 2, 3, 5, 6, 9, 10, 14, 16, 17, 18, 19, 4, 7, 8, 11, 12, 13];
const DIST = Object.entries(FACTS.ply5ValueDist).map(([k, v]) => [Number(k), v]).sort((a, b) => a[0] - b[0]);

export function render(ctx, s) {
  const {t} = s;
  // L1/L2: +1 slam
  const bigA = s.win(1, 3, 0.05, 0.6);
  if (bigA > 0) {
    const pop = lerp(2.4, 1, easeOut(s.p(1, 0.35)));
    ctx.save(); ctx.translate(960, 480); ctx.scale(pop, pop);
    text(ctx, '+1', 0, 0, {size: 380, font: 'Display Heavy', color: C.gold, glow: 80, alpha: bigA * clamp(s.p(1, 0.15))});
    ctx.restore();
    text(ctx, 'with perfect play, the first player wins by exactly one point', 960, 800, {size: 44, alpha: s.e(2, 0.6) * bigA});
  }
  // L3/L4: every opening
  const bA = s.win(3, 5, 0.6, 0.6);
  if (bA > 0) {
    const G = geom(960, 540, 124);
    const labels = {};
    ORDER.forEach((i, k) => {
      const a = s.e(4, 0.3, 0.2 + k * 0.23);
      if (a > 0) labels[i] = {text: `+${ROOT6[i]}`, color: '#1a1400', size: G.R * 0.78, alpha: a, bg: C.gold, glow: 24, font: 'Rounded Heavy', scale: easeBack(s.p(4, 0.4, 0.2 + k * 0.23))};
    });
    drawBoard(ctx, G, {cells: [], t, labels, alpha: bA});
    text(ctx, 'value of each first move', 960, 110, {size: 40, color: C.dim, alpha: bA});
    text(ctx, '21 openings · 21 wins by exactly 1', 960, 1000, {size: 46, font: 'Display Bold', color: C.gold, alpha: bA * s.e(4, 0.5, 5.4)});
  }
  // L5: histogram
  const hA = s.win(5, null);
  if (hA > 0) {
    const max = Math.max(...DIST.map((d) => d[1]));
    const x0 = 360, bw = 150, base = 820, hMax = 520;
    text(ctx, 'every position after 5 moves (406,920), by its perfect-play value', 960, 150, {size: 38, alpha: hA});
    DIST.forEach(([v, n], k) => {
      const g = s.e(5, 0.8, 0.5 + k * 0.1);
      const h = Math.max(3, (n / max) * hMax * g);
      const x = x0 + k * (bw + 10);
      const hot = v === 0 || v === 1;
      ctx.save(); ctx.globalAlpha = hA;
      ctx.fillStyle = hot ? (v === 1 ? C.gold : '#c9cee8') : 'rgba(150,165,230,0.45)';
      ctx.shadowColor = ctx.fillStyle; ctx.shadowBlur = hot ? 24 : 0;
      ctx.beginPath(); ctx.roundRect(x, base - h, bw, h, 8); ctx.fill();
      ctx.restore();
      text(ctx, v > 0 ? `+${v}` : String(v), x + bw / 2, base + 40, {size: 38, font: 'Rounded Bold', color: hot ? C.ink : C.dim, alpha: hA});
      text(ctx, fmt(n * g), x + bw / 2, base - h - 28, {size: 28, color: C.dim, alpha: hA * g});
    });
    text(ctx, '91% of positions are worth exactly 0 or +1', 960, 960, {size: 44, font: 'Display Bold', color: C.gold, alpha: hA * s.e(5, 0.6, 3)});
  }
}

export function sfx(s) {
  return [{t: s.at(1), kind: 'boom', gain: 1.2}, ...ORDER.map((_, k) => ({t: s.at(4) + 0.2 + k * 0.23, kind: 'tick', gain: 0.35, pitch: 1.4}))];
}
