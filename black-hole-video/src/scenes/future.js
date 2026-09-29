import {C, text, clamp, easeOut, lerp, rrect, rng, blackHole} from '../gfx.js';
import {geom, drawBoard} from '../board.js';

// solverPlies: moves left once ~15 cells are empty (one hole: 14; two holes: 13).
function timeline(ctx, y, plies, bookEnd, solverPlies, a, label, gap) {
  const x0 = 380, w = 1300, cw = w / plies;
  text(ctx, label, x0 - 30, y + 30, {size: 32, align: 'right', color: C.ink, alpha: a});
  for (let p = 0; p < plies; p++) {
    const solver = p >= plies - solverPlies;
    const book = p < bookEnd;
    ctx.save(); ctx.globalAlpha = a;
    rrect(ctx, x0 + p * cw + 1, y, cw - 2, 60, 4);
    ctx.fillStyle = book ? 'rgba(139,108,255,0.85)' : solver ? 'rgba(255,209,102,0.85)' : `rgba(255,84,112,${0.18 + 0.1 * Math.sin(p + gap * 6)})`;
    ctx.fill(); ctx.restore();
  }
  const gapPlies = plies - solverPlies - bookEnd;
  if (gapPlies > 0) text(ctx, `? ${gapPlies} unexplored moves ?`, x0 + (bookEnd + gapPlies / 2) * cw, y + 30, {size: 26, color: C.ink, alpha: a});
}

export function render(ctx, s) {
  const {t} = s;
  // L0: triangle grows
  const gA = s.win(0, 1);
  if (gA > 0) {
    const rows = 6 + Math.min(3, Math.floor(clamp((t - s.at(0) - 0.4) / 2) * 4));
    drawBoard(ctx, geom(960, 540, 560 / rows, rows), {cells: [], t, alpha: gA});
    text(ctx, `${rows} rows`, 960, 1000, {size: 44, font: 'Display Bold', alpha: gA});
  }
  // L1-L3 timelines
  const tA = s.win(1, null);
  if (tA > 0) {
    const shrink = s.e(3, 0.8, 0.3);
    ctx.save(); ctx.translate(0, -shrink * 180);
    timeline(ctx, 300, 20, 6, 14, tA, 'today: 6 rows', 0);
    timeline(ctx, 420, 44, 0, 14, tA * s.e(2, 0.5, 4.0), '9 rows', 1);
    timeline(ctx, 540, 34, 0, 13, tA * s.e(3, 0.5, 0.2), 'diamond', 2);
    text(ctx, 'book', 440, 250, {size: 28, color: C.violet, alpha: tA * s.e(1, 0.5, 1)});
    text(ctx, 'exact solver: last ~15 empty cells', 1680, 250, {size: 28, color: C.gold, align: 'right', alpha: tA * s.e(1, 0.5, 1)});
    ctx.restore();
    // diamond with two holes
    const dA = s.e(3, 0.8, 2.5);
    if (dA > 0) diamond(ctx, 960, 770, 44, t, dA);
    // question marks
    const qA = s.win(4, null);
    if (qA > 0) {
      const r = rng(4);
      for (let i = 0; i < 18; i++) {
        const x = 500 + r() * 900, y = 150 + ((r() * 600 - (t - s.at(3)) * (15 + r() * 25)) % 600 + 600) % 600;
        text(ctx, '?', x, y, {size: 40 + r() * 50, font: 'Display Light', color: C.dim, alpha: qA * 0.4});
      }
    }
  }
}

function diamond(ctx, cx, cy, d, t, a) {
  const rows = [1, 2, 3, 4, 5, 6, 5, 4, 3, 2, 1];
  const pts = [];
  rows.forEach((n, r) => { for (let c = 0; c < n; c++) pts.push([cx + (c - (n - 1) / 2) * d, cy + (r - 5) * d * 0.866]); });
  ctx.save(); ctx.globalAlpha *= a;
  const holes = [9, 27];
  const r = rng(31);
  pts.forEach(([x, y], i) => {
    if (holes.includes(i)) return;
    ctx.beginPath(); ctx.arc(x, y, d * 0.36, 0, Math.PI * 2);
    ctx.fillStyle = r() < 0.5 ? 'rgba(77,163,255,0.85)' : 'rgba(255,138,61,0.85)';
    ctx.fill();
  });
  holes.forEach((h) => blackHole(ctx, pts[h][0], pts[h][1], d * 0.3, t, 1));
  ctx.restore();
  text(ctx, 'two black holes', cx + 360, cy, {size: 34, color: C.hole, align: 'left', alpha: a});
}
