import {C, text, clamp, easeBack} from '../gfx.js';
import {geom, drawBoard, FACTS, rc} from '../board.js';

const G = geom(960, 520, 140, 5);
const ROOT5 = FACTS.root5.moves;

export function render(ctx, s) {
  const {t} = s;
  const cellAlpha = G.pts.map((_, i) => clamp((t - s.at(0) - 0.4 - rc(i)[0] * 0.25) / 0.4));
  const labels = {};
  for (let i = 0; i < G.n; i++) {
    const a = s.e(2, 0.35, 0.5 + i * 0.28);
    if (a > 0) labels[i] = {text: String(ROOT5[i]), color: C.ink, size: G.R * 0.9, alpha: a, bg: 'rgba(60,66,110,0.9)', font: 'Rounded Bold'};
  }
  drawBoard(ctx, G, {cells: [], t, cellAlpha, labels, alpha: 1 - 0.6 * s.e(3, 0.8)});
  text(ctx, '5 rows · 15 cells · pieces 1–7', 960, 110, {size: 38, color: C.dim, alpha: s.e(0, 0.6, 1.5)});
  const dA = s.win(1, 2, 0.3, 0.5);
  if (dA > 0) {
    const pop = easeBack(s.p(1, 0.5, 2.2));
    ctx.save(); ctx.translate(960, 520); ctx.scale(pop, pop);
    text(ctx, 'DRAW', 0, 0, {size: 200, font: 'Display Heavy', color: C.ink, glow: 30, alpha: dA * clamp(pop)});
    ctx.restore();
  }
  text(ctx, 'every opening: 0', 960, 980, {size: 46, font: 'Display Bold', alpha: s.e(2, 0.5, 4.8)});
  text(ctx, 'solved completely', 1700, 520, {size: 30, color: C.good, alpha: s.e(1, 0.5, 0.5), align: 'center'});
}
