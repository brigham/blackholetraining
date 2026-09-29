import {C, text, clamp, easeOut, lerp, rrect, card, rng, fmt, bar} from '../gfx.js';
import {FACTS} from '../board.js';

const COUNTS = [0, 1, 2, 3, 4, 5].map((p) => FACTS.plyCounts[p]);
const TOTAL = COUNTS.reduce((a, b) => a + b, 0);
const TASKS = 10173;

export function render(ctx, s) {
  const {t} = s;
  // L0 title
  text(ctx, '6 rows · 21 cells · 20 moves', 960, 200, {size: 60, font: 'Display Bold', alpha: s.win(0, 1)});
  // L1-L2 timeline of plies
  const tlA = s.win(1, 3, 0.5, 0.5);
  if (tlA > 0) {
    const x0 = 160, w = 80;
    for (let p = 0; p < 20; p++) {
      const x = x0 + p * w;
      const solver = p >= 6 ? s.e(1, 0.4, 2.5 + (19 - p) * 0.15) : 0;
      const book = p < 6 ? s.e(2, 0.4, 3.0 + p * 0.2) : 0;
      rrect(ctx, x + 4, 460, w - 8, 110, 12);
      ctx.save(); ctx.globalAlpha = tlA;
      ctx.fillStyle = book ? `rgba(77,163,255,${0.15 + 0.7 * book})` : solver ? `rgba(255,209,102,${0.12 + 0.7 * solver})` : 'rgba(255,255,255,0.06)';
      ctx.fill(); ctx.restore();
      text(ctx, String(p + 1), x + w / 2, 515, {size: 30, font: 'Rounded Bold', color: C.bg, alpha: tlA * Math.max(book, solver)});
      text(ctx, String(p + 1), x + w / 2, 515, {size: 30, font: 'Rounded Bold', color: C.dim, alpha: tlA * (1 - Math.max(book, solver))});
    }
    text(ctx, 'move', 120, 515, {size: 26, color: C.dim, align: 'right', alpha: tlA});
    text(ctx, 'EXACT SOLVER — last ~15 empty cells', x0 + 13 * w, 640, {size: 34, color: C.gold, alpha: tlA * s.e(1, 0.5, 3.5)});
    text(ctx, 'OPENING BOOK — moves 1–6', x0 + 3 * w, 390, {size: 34, color: C.p1, alpha: tlA * s.e(2, 0.5, 4)});
  }
  // L3 counts per ply (log bars) + node counter
  const cA = s.win(3, 4);
  if (cA > 0) {
    const maxL = Math.log10(COUNTS[5]);
    COUNTS.forEach((n, p) => {
      const y = 230 + p * 95;
      const g = s.e(3, 0.8, 0.5 + p * 0.3);
      text(ctx, `after ${p} moves`, 420, y, {size: 32, color: C.dim, align: 'right', alpha: cA});
      bar(ctx, 450, y - 22, 900, 44, g * Math.max(0.03, Math.log10(n + 1) / maxL), p === 5 ? C.gold : C.p1, {alpha: cA});
      text(ctx, fmt(n * g), 1380, y, {size: 38, font: 'Rounded Bold', align: 'left', alpha: cA});
    });
    text(ctx, `${fmt(TOTAL)} positions in the book (bars on a log scale)`, 960, 830, {size: 34, color: C.ink, alpha: cA * s.e(3, 0.5, 3)});
    const n = 503047131 * easeOut(clamp((t - s.at(3) - 6.5) / 3));
    text(ctx, `one position: ${fmt(n)} steps`, 960, 950, {size: 52, font: 'Display Bold', color: C.gold, alpha: cA * s.e(3, 0.4, 6.3)});
  }
  // L4 grid of tasks
  const gA = s.win(4, null);
  if (gA > 0) {
    const cols = 150, cell = 11, x0 = 960 - (cols * cell) / 2, y0 = 170;
    const prog = clamp((t - s.at(4) - 1) / (s.dur - s.at(4) - 3));
    const r = rng(4);
    ctx.save(); ctx.globalAlpha = gA * (1 - 0.5 * s.e(5, 0.6));
    for (let i = 0; i < TASKS; i++) {
      const at = r();
      const pre = r() < 0.04; // spot VM preempted: flashes red, retried
      const x = x0 + (i % cols) * cell, y = y0 + Math.floor(i / cols) * cell;
      let col = 'rgba(255,255,255,0.07)';
      if (prog > at) col = C.good;
      else if (prog > at - 0.03) col = pre ? C.bad : C.gold;
      ctx.fillStyle = col;
      ctx.fillRect(x, y, cell - 2, cell - 2);
    }
    ctx.restore();
    text(ctx, `${fmt(Math.min(TASKS, TASKS * prog * 1.02))} / ${fmt(TASKS)} tasks · cheap "spot" machines that can vanish at any moment`, 960, 960, {size: 32, alpha: gA});
    const hA = s.e(5, 0.6);
    if (hA > 0) {
      card(ctx, 460, 350, 1000, 300, {alpha: hA, glow: 'rgba(255,209,102,0.3)'});
      text(ctx, '≈ 16,000 CPU-hours', 960, 460, {size: 90, font: 'Display Heavy', color: C.gold, glow: 20, alpha: hA});
      text(ctx, '≈ 1.8 years of one computer', 960, 570, {size: 44, alpha: hA * s.e(5, 0.5, 1.2)});
    }
  }
}

export function sfx(s) {
  return [{t: s.at(5), kind: 'chime'}];
}
