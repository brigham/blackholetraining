import {C, text, clamp, easeOut, easeInOut, lerp, chip} from '../gfx.js';
import {GAME, geom, drawBoard, cellsAfter, isSafe, neighbors} from '../board.js';
import {ENTRIES, LOCK_SLOT, notebook} from '../notebook.js';

// Real position: the perfect game after 16 plies. Blue's locked +5 (cell 14)
// and +6 (cell 19) swapped gives a different board with the same future.
const PLY = 16;
const A = cellsAfter(GAME.moves, PLY);
const B = A.slice(); [B[14], B[19]] = [A[19], A[14]];
const LOCKED = [...A.keys()].filter((i) => A[i] && isSafe(A, i));
if (!LOCKED.includes(14) || !LOCKED.includes(19) || A[14] !== 5 || A[19] !== 6) throw new Error('transposition: expected locked blue 5 and 6');
if (!ENTRIES[LOCK_SLOT].cells.every((v, i) => v === A[i])) throw new Error('transposition: notebook slot is not position A');
// L1 lock-in: ply 10 (+6 at cell 19) locks +5 at cell 14.
const LOCK_PLY = 10, LOCK_PIECE = 14;
const LOCK_MOVE = GAME.moves[LOCK_PLY];
if (LOCK_MOVE !== 19) throw new Error('transposition: expected ply 10 at cell 19');

const NB_CORNER = [1640, 300, 0.36], NB_BIG = [1450, 545, 0.62];

export function render(ctx, s) {
  const {t} = s;
  const mid = (i, f) => s.at(i) + f * (s.ends[i] - s.at(i));
  const after = (t0, d = 0.5) => easeOut((t - t0) / d);
  chip(ctx, 'SHORTCUT 3 · NUMBERS THAT STOP MATTERING', s.e(0, 0.5));

  // notebook: in the corner, out of the way for the side-by-side, then up front
  const lookT = mid(3, 0.35);
  const big = easeInOut((t - lookT) / 1.0);
  const nbA = Math.min(s.e(0, 0.6, 0.2), 1 - s.e(2, 0.5) + after(lookT - 0.3, 0.5));
  const [nx, ny, nk] = NB_CORNER.map((v, i) => lerp(v, NB_BIG[i], big));
  const hit = after(lookT + 1.1, 0.4);
  notebook(ctx, nx, ny, {alpha: nbA, scale: nk, t, hl: hit > 0 ? {[LOCK_SLOT]: C.good} : {}});

  // L0-L1: one board; a piece gets surrounded and locks in
  const oneA = s.win(-1, 2, 0, 0.5);
  if (oneA > 0) {
    const G = geom(880, 560, 110);
    const placeT = mid(1, 0.3);
    const placed = t >= placeT;
    const cells = cellsAfter(GAME.moves, placed ? LOCK_PLY + 1 : LOCK_PLY);
    const appear = cells.map((_, i) => (i === LOCK_MOVE ? clamp((t - placeT) / 0.35) : 1));
    const lockP = clamp((t - placeT - 0.4) / 0.7);
    const ring = {};
    if (!placed && t > s.at(1)) for (const n of neighbors(LOCK_PIECE)) if (!cells[n]) ring[n] = `rgba(255,209,102,${0.5 + 0.5 * Math.sin(t * 7)})`;
    const dim = {};
    for (let i = 0; i < 21; i++) if (cells[i] && i !== LOCK_PIECE && i !== LOCK_MOVE) dim[i] = 0.6 * s.e(1, 0.5);
    drawBoard(ctx, G, {cells, t, appear, ring, dim, locked: {[LOCK_PIECE]: lockP}, alpha: oneA * s.e(0, 0.6)});
    text(ctx, placed ? 'surrounded → can never be swallowed → never costs a point' : 'one empty neighbor left…', 880, 1010,
      {size: 40, color: placed ? C.good : C.ink, font: 'Display Bold', alpha: oneA * s.e(1, 0.5, 0.4)});
  }

  // L2-L3: two boards that differ only in locked pieces, then merge
  const bA = s.win(2, null, 0.6);
  if (bA > 0) {
    const merge = easeInOut((t - s.at(3) - 0.3) / 1.6);
    const toSide = easeInOut((t - lookT) / 1.0);
    const Ga = geom(lerp(lerp(540, 960, merge), 600, toSide), lerp(500, 520, toSide), lerp(100, 80, toSide));
    const Gb = geom(lerp(1380, 960, merge), 500, 100);
    const locked = Object.fromEntries(LOCKED.map((i) => [i, 1]));
    const fadeNums = after(mid(2, 0.75), 0.8);
    const hl = s.e(2, 0.5, 1.0) > 0 && fadeNums < 1 ? {14: C.gold, 19: C.gold} : {};
    const dim = Object.fromEntries(LOCKED.map((i) => [i, fadeNums * 0.55]));
    drawBoard(ctx, Gb, {cells: B, t, alpha: bA * (1 - merge), locked, ring: hl, dim});
    drawBoard(ctx, Ga, {cells: A, t, alpha: bA, locked, ring: hl, dim});
    text(ctx, 'board 1', Ga.cx, 150, {size: 30, color: C.dim, alpha: bA * (1 - merge)});
    text(ctx, 'board 2', Gb.cx, 150, {size: 30, color: C.dim, alpha: bA * (1 - merge)});
    text(ctx, 'blue\'s locked 5 and 6 swapped', 960, 900, {size: 38, alpha: bA * s.e(2, 0.5, 1) * (1 - merge)});
    text(ctx, 'locked → the number no longer matters', 960, 975,
      {size: 40, color: C.good, font: 'Display Bold', alpha: bA * fadeNums * (1 - merge)});
    text(ctx, 'same future → one game', Ga.cx, 150, {size: 40, color: C.gold, alpha: bA * after(s.at(3) + 1.8) * (1 - toSide)});
    text(ctx, 'already solved ✓', Ga.cx, 920, {size: 46, font: 'Display Bold', color: C.good, alpha: bA * hit});
  }
}
