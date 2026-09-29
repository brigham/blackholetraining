import {C, text, clamp, easeInOut, lerp, chip, card, rng} from '../gfx.js';
import {GAME, geom, drawBoard, cellsAfter, isSafe} from '../board.js';

// Real position: the perfect game after 16 plies. Blue's locked +5 (cell 14)
// and +6 (cell 19) swapped gives a different history with the same future.
const PLY = 16;
const A = cellsAfter(GAME.moves, PLY);
const B = A.slice(); [B[14], B[19]] = [A[19], A[14]];
const LOCKED = [...A.keys()].filter((i) => A[i] && isSafe(A, i));

const hex = (r) => Array.from({length: 4}, () => Math.floor(r() * 65536).toString(16).padStart(4, '0')).join('');

export function render(ctx, s) {
  const {t} = s;
  chip(ctx, 'SHORTCUT 2 · TRANSPOSITION TABLE', s.e(0, 0.5));
  // L0: notebook teaser
  const nA = s.win(0, 1);
  if (nA > 0) notebook(ctx, 960, 560, nA, t, 12);

  // L1: one history — the board fills in turn order
  const hA = s.win(1, 2);
  if (hA > 0) {
    const G = geom(960, 520, 110);
    const k = Math.min(PLY, Math.floor(clamp((t - s.at(1) - 0.5) / 7) * PLY));
    drawBoard(ctx, G, {cells: cellsAfter(GAME.moves, k), t, alpha: hA});
    text(ctx, 'each number = when it was played → one position, one history', 960, 1000, {size: 38, alpha: hA * s.e(1, 0.5, 5)});
  }
  // L2/L3: two boards that differ only in locked pieces, then merge
  const nbT = s.at(3) + 6.5; // notebook takes over
  const bA = Math.min(s.win(2, null), 1 - clamp((t - nbT) / 0.6));
  if (bA > 0) {
    const merge = easeInOut(clamp((t - s.at(3) - 0.8) / 1.6));
    const Ga = geom(lerp(540, 960, merge), 500, 100), Gb = geom(lerp(1380, 960, merge), 500, 100);
    const lockP = s.e(2, 0.8, 3.0);
    const locked = Object.fromEntries(LOCKED.map((i) => [i, lockP]));
    const fadeNums = s.e(2, 0.8, 7.5);
    const hl = {14: C.gold, 19: C.gold};
    for (const [G, cells, label] of [[Ga, A, 'position A'], [Gb, B, 'position B']]) {
      drawBoard(ctx, G, {cells, t, alpha: bA * (label === 'position B' ? 1 - merge * 0.999 : 1), locked,
        ring: lockP < 1 ? hl : {}, dim: Object.fromEntries(LOCKED.map((i) => [i, fadeNums * 0.55]))});
      text(ctx, label, G.cx, 150, {size: 30, color: C.dim, alpha: bA * (1 - merge)});
    }
    text(ctx, 'blue\'s 5 and 6 swapped — both locked in', 960, 880, {size: 36, alpha: bA * s.e(2, 0.5, 1) * (1 - merge)});
    text(ctx, 'can never be swallowed → the number no longer matters', 960, 960,
      {size: 40, color: C.good, font: 'Display Bold', alpha: bA * fadeNums * (1 - merge)});
    if (merge > 0.95) text(ctx, 'same future → solve it once', 960, 150, {size: 40, color: C.gold, alpha: bA});
  }
  const nbA = clamp((t - nbT) / 0.6);
  if (nbA > 0) notebook(ctx, 960, 560, nbA, t - nbT + 1, 12);
}

function notebook(ctx, cx, cy, a, t, rows) {
  card(ctx, cx - 420, cy - 300, 840, 600, {alpha: a});
  text(ctx, 'SOLVED POSITIONS', cx, cy - 250, {size: 30, spacing: 6, color: C.gold, alpha: a});
  const r = rng(9);
  for (let i = 0; i < rows; i++) {
    const y = cy - 190 + i * 40;
    const v = Math.floor(r() * 5) - 1;
    text(ctx, hex(r), cx - 360, y, {size: 28, font: 'Mono', align: 'left', color: C.dim, alpha: a * clamp(t * 2 - i * 0.1)});
    text(ctx, v > 0 ? `+${v}` : String(v), cx + 360, y, {size: 28, font: 'Mono', align: 'right', color: v > 0 ? C.p1 : v < 0 ? C.p2 : C.ink, alpha: a * clamp(t * 2 - i * 0.1)});
  }
}
