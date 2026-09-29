import {C, text, clamp, easeOut, easeInOut, lerp, chip, card, rng, line} from '../gfx.js';
import {GAME, geom, drawBoard, cellsAfter, isSafe} from '../board.js';

// Real position: the perfect game after 16 plies. Blue's locked +5 (cell 14)
// and +6 (cell 19) swapped gives a different history with the same future.
const PLY = 16;
const A = cellsAfter(GAME.moves, PLY);
const B = A.slice(); [B[14], B[19]] = [A[19], A[14]];
const LOCKED = [...A.keys()].filter((i) => A[i] && isSafe(A, i));
const banked = LOCKED.reduce((s, i) => s + A[i], 0);

const hex = (r) => Array.from({length: 4}, () => Math.floor(r() * 65536).toString(16).padStart(4, '0')).join('');

export function render(ctx, s) {
  const {t} = s;
  chip(ctx, 'TRICK 2 · TRANSPOSITION TABLE', s.e(0, 0.5));
  // L0: notebook teaser
  const nA = s.win(0, 1);
  if (nA > 0) notebook(ctx, 960, 560, nA, t, 12);

  // L1: one history — show numbers ticking = turn order
  const hA = s.win(1, 2);
  if (hA > 0) {
    const G = geom(960, 520, 110);
    const k = Math.min(PLY, Math.floor(clamp((t - s.at(1) - 0.5) / 7) * PLY));
    drawBoard(ctx, G, {cells: cellsAfter(GAME.moves, k), t, alpha: hA});
    text(ctx, 'each number = when it was played → one position, one history', 960, 1000, {size: 38, alpha: hA * s.e(1, 0.5, 5)});
  }
  // L2/L3: two boards
  const bA = s.win(2, 4);
  if (bA > 0) {
    const merge = easeInOut(clamp((t - s.at(3) - 0.8) / 1.6));
    const Ga = geom(lerp(540, 960, merge), 500, 100), Gb = geom(lerp(1380, 960, merge), 500, 100);
    const lockP = s.e(2, 0.8, 3.0);
    const locked = Object.fromEntries(LOCKED.map((i) => [i, lockP]));
    const drain = s.e(2, 0.8, 7.5);
    // locked numbers fade to "banked"
    const hideNums = drain;
    const hl = {14: C.gold, 19: C.gold};
    for (const [G, cells, label] of [[Ga, A, 'history A'], [Gb, B, 'history B']]) {
      drawBoard(ctx, G, {cells, t, alpha: bA * (label === 'history B' ? 1 - merge * 0.999 : 1), locked,
        ring: lockP < 1 ? hl : {}, dim: Object.fromEntries(LOCKED.map((i) => [i, hideNums * 0.55]))});
      text(ctx, label, G.cx, 150, {size: 30, color: C.dim, alpha: bA * (1 - merge)});
    }
    text(ctx, 'blue\'s 5 and 6 swapped — both locked in', 960, 880, {size: 36, alpha: bA * s.e(2, 0.5, 1) * (1 - merge)});
    const cA = drain * bA;
    card(ctx, 760, 910, 400, 110, {alpha: cA});
    text(ctx, `banked: +${banked}`, 960, 965, {size: 48, font: 'Rounded Bold', color: C.good, alpha: cA});
    if (merge > 0.95) text(ctx, 'same future → solve it once', 960, 150, {size: 40, color: C.gold, alpha: bA});
  }
  // L3 tail + L4: notebook + fingerprint
  const fA = s.win(4, null);
  if (fA > 0) fingerprint(ctx, s, fA);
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

function fingerprint(ctx, s, a) {
  const G = geom(560, 540, 96);
  const cells = cellsAfter(GAME.moves, 8);
  drawBoard(ctx, G, {cells, t: s.t, alpha: a});
  const r = rng(21);
  const pieces = [...cells.keys()].filter((i) => cells[i]);
  let acc = 0n;
  pieces.forEach((idx, k) => {
    const code = hex(r);
    const p = clamp((s.t - s.at(4) - 1.5 - k * 0.45) / 0.9);
    if (p <= 0) return;
    acc ^= BigInt('0x' + code);
    const [x0, y0] = G.pts[idx];
    const x = lerp(x0, 1080, easeOut(p)), y = lerp(y0, 250 + k * 62, easeOut(p));
    text(ctx, code, x, y, {size: 30, font: 'Mono', align: 'left', color: cells[idx] > 0 ? C.p1Hi : C.p2Hi, alpha: a * clamp(p * 3)});
    if (k > 0) text(ctx, '⊕', 1050, 250 + k * 62, {size: 30, color: C.dim, alpha: a * p});
  });
  const done = clamp((s.t - s.at(4) - 1.5 - pieces.length * 0.45 - 0.6) / 0.6);
  line(ctx, 1040, 250 + pieces.length * 62 - 20, 1460, 250 + pieces.length * 62 - 20, C.dim, 2, a * done);
  text(ctx, acc.toString(16).padStart(16, '0'), 1080, 250 + pieces.length * 62 + 30, {size: 38, font: 'Mono', align: 'left', color: C.gold, glow: 20, alpha: a * done});
  text(ctx, 'fingerprint', 1560, 250 + pieces.length * 62 + 30, {size: 28, color: C.dim, align: 'left', alpha: a * done});
}
