import {C, text, clamp, easeOut, easeInOut, lerp, chip} from '../gfx.js';
import {GAME, geom, drawBoard, cellsAfter, symMaps, applySym} from '../board.js';

const BASE = cellsAfter(GAME.moves, 7);
const MAPS = symMaps(6);
const VARIANTS = MAPS.map((m) => applySym(BASE, m));
const NAMES = ['original', 'rotate 120°', 'rotate 240°', 'flip', 'flip', 'flip'];

// Which symmetry map equals a +120° rotation of the drawn board (so the
// animated rotation can land on an upright, correctly-permuted board).
const ROT_G = geom(960, 560, 120);
const ROT_CY = ROT_G.pts.reduce((a, p) => a + p[1], 0) / ROT_G.n;
const ROT = MAPS.find((m) => ROT_G.pts.every(([x, y], i) => {
  const a = 2 * Math.PI / 3, dx = x - 960, dy = y - ROT_CY;
  const [tx, ty] = [960 + dx * Math.cos(a) - dy * Math.sin(a), ROT_CY + dx * Math.sin(a) + dy * Math.cos(a)];
  return Math.hypot(ROT_G.pts[m[i]][0] - tx, ROT_G.pts[m[i]][1] - ty) < 1;
}));

export function render(ctx, s) {
  const {t} = s;
  chip(ctx, 'SHORTCUT 3 · SYMMETRY', s.e(0, 0.5));
  // L0: big board rotating continuously as a teaser
  const bigA = s.win(0, 1, 0.5, 0.5);
  if (bigA > 0) {
    const rp = easeInOut(clamp((t - s.at(0) - 0.4) / 1.4));
    if (rp >= 1) {
      drawBoard(ctx, ROT_G, {cells: applySym(BASE, ROT), t, alpha: bigA});
    } else {
      ctx.save();
      ctx.translate(960, ROT_CY); ctx.rotate(rp * (2 * Math.PI / 3)); ctx.translate(-960, -ROT_CY);
      drawBoard(ctx, ROT_G, {cells: BASE, t, alpha: bigA});
      ctx.restore();
    }
  }
  // L1/L2: six around a ring, then fold together
  const dA = s.e(2, 0.6, 5.5);
  const ringA = s.win(1, null, 0.5, 0.5) * (1 - dA);
  if (ringA > 0) {
    const fold = easeInOut(clamp((t - s.at(2) - 2.5) / 1.8));
    VARIANTS.forEach((cells, k) => {
      const appear = s.e(1, 0.5, 0.6 + k * 0.5);
      const gx = 460 + (k % 3) * 500, gy = 330 + Math.floor(k / 3) * 420;
      const x = lerp(gx, 960, fold), y = lerp(gy, 545, fold);
      const G = geom(x, y, lerp(46, 80, fold));
      drawBoard(ctx, G, {cells, t, alpha: ringA * appear * (k === 0 ? 1 : clamp(1 - fold * 1.6))});
      text(ctx, NAMES[k], x, y + 160, {size: 26, color: C.dim, alpha: ringA * appear * (1 - fold)});
    });
    text(ctx, 'same game, six ways', 960, 90, {size: 44, font: 'Display Bold', color: C.gold, alpha: ringA * s.e(1, 0.5, 3.8) * (1 - fold)});
    text(ctx, 'all six share one value → store one', 960, 1000, {size: 40, alpha: ringA * fold});
  }
  // end of L2: stored once
  if (dA > 0) {
    drawBoard(ctx, geom(960, 470, 80), {cells: BASE, t, alpha: dA * 0.6});
    text(ctx, 'store 1 of 6', 960, 850, {size: 110, font: 'Display Heavy', color: C.gold, glow: 40, alpha: dA});
  }
}
