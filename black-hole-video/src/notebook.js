// The solver's notebook (transposition table), drawn as a card of solved boards.
// Entries are real positions from the perfect game with their solved values
// (blue's final margin under perfect play).
import {C, text, card} from './gfx.js';
import {GAME, geom, drawBoard, cellsAfter, pieceAt} from './board.js';

function alternatives(ply) {
  const base = cellsAfter(GAME.moves, ply);
  return Object.entries(GAME.plies[ply].scores).map(([c, val]) => {
    const cells = [...base]; cells[c] = pieceAt(ply);
    return {cells, val};
  });
}

export const ENTRIES = [
  {cells: cellsAfter(GAME.moves, 16), val: GAME.plies[16].value},
  ...alternatives(16), ...alternatives(17), ...alternatives(18).slice(0, 1),
];
// The last slot is left for the symmetry scene's position to be written into.
export const SYM_SLOT = ENTRIES.length;
ENTRIES.push({cells: cellsAfter(GAME.moves, 7), val: GAME.plies[7].value});
// Slot holding the transposition scene's position (ply 16).
export const LOCK_SLOT = 0;

const COLS = 4, SW = 190, SH = 200;
export const NB_W = COLS * SW + 60;
export const NB_H = Math.ceil(ENTRIES.length / COLS) * SH + 110;
export const SLOT_D = 22;

/** Center of slot i in notebook-local coordinates. */
export function slotLocal(i) {
  return [(i % COLS - (COLS - 1) / 2) * SW, -NB_H / 2 + 110 + Math.floor(i / COLS) * SH + 70];
}

/** Center of slot i on screen for a notebook drawn at (cx, cy) with scale k. */
export function slotPos(cx, cy, k, i) {
  const [x, y] = slotLocal(i);
  return [cx + x * k, cy + y * k];
}

/**
 * o.shown  number of entries written so far (fractional fades the next one in)
 * o.hide   slot indices to leave empty
 * o.hl     {slot: color} highlight ring around an entry
 */
export function notebook(ctx, cx, cy, o = {}) {
  const {alpha = 1, scale = 1, t = 0, shown = ENTRIES.length, hide = [], hl = {}} = o;
  if (alpha <= 0) return;
  ctx.save();
  ctx.translate(cx, cy); ctx.scale(scale, scale);
  card(ctx, -NB_W / 2, -NB_H / 2, NB_W, NB_H, {alpha});
  text(ctx, 'SOLVED POSITIONS', 0, -NB_H / 2 + 50, {size: 30, spacing: 6, color: C.gold, alpha});
  ENTRIES.forEach((e, i) => {
    const a = alpha * Math.max(0, Math.min(1, shown - i));
    if (a <= 0 || hide.includes(i)) return;
    const [x, y] = slotLocal(i);
    if (hl[i]) {
      ctx.save();
      ctx.globalAlpha *= alpha;
      ctx.beginPath(); ctx.roundRect(x - SW / 2 + 8, y - 80, SW - 16, SH - 12, 16);
      ctx.strokeStyle = hl[i]; ctx.lineWidth = 5; ctx.shadowColor = hl[i]; ctx.shadowBlur = 24; ctx.stroke();
      ctx.restore();
    }
    drawBoard(ctx, geom(x, y - 6, SLOT_D), {cells: e.cells, t, alpha: a});
    text(ctx, e.val > 0 ? `+${e.val}` : String(e.val), x, y + 82, {size: 28, font: 'Rounded Bold',
      color: e.val > 0 ? C.p1 : C.ink, alpha: a});
  });
  ctx.restore();
}
