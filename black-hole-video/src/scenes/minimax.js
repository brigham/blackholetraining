import {C, text, clamp, easeOut, lerp, line, chip} from '../gfx.js';
import {FACTS, GAME, geom, drawBoard, piece, cellsAfter, swallowed} from '../board.js';

// ---------- part 1: the real endgame (perfect game, ply 18) ----------
// Cells 0, 1, 2 (the top corner) are empty and blue holds its 10. Each leaf is
// scored with the board model: blue's final margin (+ = blue ahead).
const PLY = 18;
const BASE = cellsAfter(GAME.moves, PLY);
const EMPTY = [0, 1, 2].filter((i) => !BASE[i]);
if (EMPTY.length !== 3 || BASE.some((v, i) => i > 2 && !v)) throw new Error('minimax: expected cells 0-2 empty at ply 18');
// Blue's real move first, so it sits on the left as option A.
const OPTS = [GAME.moves[PLY], ...EMPTY.filter((c) => c !== GAME.moves[PLY])];
const margin = (cells) => { const s = swallowed(cells); return s.player2 - s.player1; };
const TREE = OPTS.map((b, k) => {
  const replies = EMPTY.filter((c) => c !== b).map((o) => {
    const cells = [...BASE]; cells[b] = 10; cells[o] = -10;
    return {o, hole: EMPTY.find((c) => c !== b && c !== o), val: margin(cells)};
  });
  const val = Math.min(...replies.map((r) => r.val));
  return {b, replies, val, pick: replies.findIndex((r) => r.val === val), x: 860 + k * 400};
});
const ROOT_VAL = Math.max(...TREE.map((n) => n.val));
const BEST = TREE.findIndex((n) => n.val === ROOT_VAL);
if (BEST !== 0 || ROOT_VAL !== GAME.plies[PLY].value) throw new Error('minimax: tree disagrees with the perfect game');

const ROOT = [1260, 190], MID_Y = 470, LEAF_Y = 770, LEAF_DX = 118, CROP_D = 60;
const sign = (v) => (v > 0 ? `+${v}` : v < 0 ? `−${-v}` : '0');

// ---------- part 3: illustrative pruning tree (blue's margin at the tips) ----------
const PRUNE_LEAVES = [[2, 1, 3, 2], [-2, 3, 1, 2], [3, 2, 4, -1]];
const PT = PRUNE_LEAVES.map((vals, k) => ({vals, x: 480 + k * 480}));
{
  // alpha-beta, left to right: which tips are never looked at
  let alpha = -Infinity;
  for (const n of PT) {
    n.seen = 0;
    n.val = Infinity;
    for (const v of n.vals) {
      n.seen++;
      n.val = Math.min(n.val, v);
      if (n.val <= alpha) break;
    }
    alpha = Math.max(alpha, n.val);
  }
}
const SKIPPED = PT.reduce((a, n) => a + n.vals.length - n.seen, 0);
const TIPS = PRUNE_LEAVES.flat().length;
// Same answer as plain minimax.
if (Math.max(...PRUNE_LEAVES.map((v) => Math.min(...v))) !== Math.max(...PT.map((n) => n.val))) {
  throw new Error('minimax: pruning changed the answer');
}

function node(ctx, x, y, r, stroke, o = {}) {
  const {alpha = 1, glow = 0, fill = C.cell, width = 5} = o;
  if (alpha <= 0) return;
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = fill; ctx.fill();
  if (glow) { ctx.shadowColor = stroke; ctx.shadowBlur = glow; }
  ctx.lineWidth = width; ctx.strokeStyle = stroke; ctx.stroke();
  ctx.restore();
}

/** The top-corner crop of the board (cells 0-2) at (x, y). */
function crop(ctx, t, x, y, cells, o = {}) {
  drawBoard(ctx, geom(x, y, CROP_D, 2), {cells, t, ...o});
}

export function render(ctx, s) {
  const {t} = s;
  // time `f` of the way through line i
  const mid = (i, f) => s.at(i) + f * (s.ends[i] - s.at(i));
  const after = (t0, d = 0.5) => easeOut((t - t0) / d);
  chip(ctx, 'THE METHOD · MINIMAX', s.e(0, 0.5));

  const p1 = s.win(-1, 6, 0, 0.6);
  if (p1 > 0) endgame(ctx, s, mid, after, p1);
  const p3 = s.e(6, 0.7);
  if (p3 > 0) pruning(ctx, s, mid, after, p3);
}

function endgame(ctx, s, mid, after, alpha) {
  const {t} = s;
  // L0 full board center stage; L1 it moves left to make room for the tree.
  const mv = s.e(1, 1.0);
  const zoom = s.e(5, 1.4); // L5: the whole tree shrinks to the bottom
  const G = geom(lerp(960, 290, mv), lerp(560, 600, mv), lerp(118, 60, mv));
  const pulse = `rgba(255,209,102,${0.55 + 0.45 * Math.sin(t * 6)})`;
  const ring = Object.fromEntries(EMPTY.map((c) => [c, mv < 1 ? pulse : 'rgba(255,209,102,0.55)']));
  const boardA = alpha * s.e(0, 0.8) * (1 - zoom);
  drawBoard(ctx, G, {cells: BASE, t, ring, alpha: boardA});
  // blue's 10, waiting to be placed
  const [tx, ty] = G.pts[0];
  piece(ctx, tx + G.d * 1.6, ty - G.d * 0.2 + Math.sin(t * 2.2) * 6, G.R * 1.05, 10, {glow: 1.2, alpha: boardA * s.e(0, 0.6, 0.8)});
  text(ctx, 'Three empty cells. Blue to move.', 960, 1010, {size: 42, alpha: alpha * s.win(0, 1)});
  text(ctx, 'the real game, two moves from the end', G.cx, G.cy + G.d * 3.1, {size: 26, color: C.dim, alpha: boardA * s.e(1, 0.6, 0.8)});

  // The tree, drawn in its own frame so L5 can shrink it to the bottom.
  ctx.save();
  ctx.globalAlpha *= alpha;
  const sc = lerp(1, 0.3, zoom);
  ctx.translate(lerp(0, 960 - 1260 * 0.3, zoom), lerp(0, 820 - 480 * 0.3, zoom));
  ctx.scale(sc, sc);
  tree(ctx, s, mid, after);
  ctx.restore();

  // L1-L4 captions
  text(ctx, "The last move: orange takes whichever cell is better for orange", 960, 985,
    {size: 36, alpha: alpha * s.win(1, 2)});
  text(ctx, "numbers = blue's final margin   (+8 means blue wins by 8)", 960, 1035,
    {size: 26, color: C.dim, alpha: alpha * s.win(1, 3)});
  text(ctx, 'Blue: "If I play here, what will orange do?"', 960, 985, {size: 38, alpha: alpha * s.win(2, 3)});
  text(ctx, "each option is worth orange's best reply", 960, 985, {size: 38, alpha: alpha * s.win(3, 4)});
  text(ctx, `blue plays the top corner and wins by ${ROOT_VAL}`, 960, 1010,
    {size: 40, color: C.gold, alpha: alpha * s.win(4, 5) * s.e(4, 0.5, 1.2)});

  if (zoom > 0) bigTree(ctx, s, mid, after, alpha);
}

function tree(ctx, s, mid, after) {
  const {t} = s;
  const rootA = s.e(2, 0.5, 0.2);
  const optA = (k) => (k === 0 ? s.e(1, 0.5, 0.5) : s.e(2, 0.5, 0.9 + k * 0.5));
  const leafA = (k) => (k === 0 ? s.e(1, 0.5, 1.4) : s.e(2, 0.5, 1.9 + k * 0.5));
  const valA = (k) => (k === 0 ? after(mid(1, 0.3)) : after(mid(2, 0.55) + k * 0.4));
  const pickP = (k) => (k === 0 ? after(mid(1, 0.5), 0.7) : after(mid(2, 0.75) + k * 0.4, 0.7));
  const midValA = (k) => s.e(3, 0.5, 0.8 + k * 0.6);
  const best = s.e(4, 0.7, 0.4);

  // root and its edges
  const [rx, ry] = ROOT;
  TREE.forEach((n, k) => {
    const a = Math.min(rootA, optA(k));
    const hot = k === BEST ? best : 0;
    line(ctx, rx, ry + 62, n.x, MID_Y - 64, hot ? C.gold : 'rgba(150,165,230,0.55)', 3 + 4 * hot, a * (1 - 0.5 * best * (k !== BEST)));
  });
  crop(ctx, t, rx, ry, [0, 0, 0], {alpha: rootA});
  node(ctx, rx, ry - 6, 76, C.gold, {alpha: best, fill: 'rgba(0,0,0,0)', width: 5, glow: 40});
  text(ctx, 'blue to move', rx - 110, ry - 6, {size: 26, align: 'right', color: C.p1, alpha: rootA});
  text(ctx, sign(ROOT_VAL), rx + 110, ry - 6, {size: 54, font: 'Rounded Bold', align: 'left', color: C.gold, alpha: best, glow: 20});

  TREE.forEach((n, k) => {
    const dim = 1 - 0.5 * best * (k !== BEST);
    const oa = optA(k) * dim;
    const cells = [0, 0, 0]; cells[n.b] = 10;
    // edges to orange's replies
    n.replies.forEach((r, j) => {
      const lx = n.x + (j ? LEAF_DX : -LEAF_DX);
      const pk = pickP(k);
      const chosen = j === n.pick;
      line(ctx, n.x, MID_Y + 58, lx, LEAF_Y - 62, chosen && pk > 0 ? C.p2 : 'rgba(150,165,230,0.55)',
        chosen ? 3 + 4 * pk : 3, leafA(k) * dim * (chosen ? 1 : 1 - 0.6 * pk));
    });
    crop(ctx, t, n.x, MID_Y, cells, {alpha: oa});
    if (k === BEST) node(ctx, n.x, MID_Y - 6, 76, C.gold, {alpha: best, fill: 'rgba(0,0,0,0)', width: 5, glow: 40});
    text(ctx, sign(n.val), n.x + 92, MID_Y - 6, {size: 46, font: 'Rounded Bold', align: 'left',
      color: k === BEST && best > 0.5 ? C.gold : C.ink, alpha: midValA(k) * dim});
    n.replies.forEach((r, j) => {
      const lx = n.x + (j ? LEAF_DX : -LEAF_DX);
      const chosen = j === n.pick;
      const la = leafA(k) * dim * (chosen ? 1 : 1 - 0.6 * pickP(k));
      const lc = [...cells]; lc[r.o] = -10;
      crop(ctx, t, lx, LEAF_Y, lc, {alpha: la, hole: {idx: r.hole, s: la}});
      text(ctx, sign(r.val), lx, LEAF_Y + 82, {size: 40, font: 'Rounded Bold', color: chosen ? C.p2 : C.ink, alpha: valA(k) * la});
    });
  });
}

// L5: the endgame tree is the bottom of a tree that goes all the way up.
function bigTree(ctx, s, mid, after, alpha) {
  // [y, nodes, label, blue?] from just above the small tree up to the root
  const ROWS = [[700, 13, 'move 18', false], [610, 10, 'move 17', true], [520, 7, 'move 16', false],
    [340, 4, 'move 3', true], [255, 3, 'move 2', false], [170, 1, 'move 1', true]];
  const t0 = s.at(5) + 1.2;
  const xs = (n) => Array.from({length: n}, (_, i) => 960 + (i - (n - 1) / 2) * 72);
  const rowA = (k) => alpha * after(t0 + k * 0.45, 0.4);
  ROWS.forEach(([y, n, label, blue], k) => {
    const a = rowA(k);
    const below = ROWS[k - 1];
    xs(n).forEach((x, i) => {
      if (k === 0) {
        // into the small tree (middle) or stubs toward the rest of the bottom
        if (i === (n - 1) >> 1) line(ctx, x, y + 14, 960, 768, 'rgba(150,165,230,0.5)', 2, a);
        else for (const dx of [-16, 16]) line(ctx, x, y + 14, x + dx, y + 46, 'rgba(150,165,230,0.35)', 2, a);
      } else if (k === 3) {
        for (const dx of [-24, 0, 24]) line(ctx, x, y + 14, x + dx * 1.6, y + 60, 'rgba(150,165,230,0.3)', 2, a, [3, 7]);
      } else {
        const bx = xs(below[1]);
        bx.forEach((cx, j) => {
          if (Math.floor((j * n) / bx.length) === i) line(ctx, x, y + 14, cx, below[0] - 14, 'rgba(150,165,230,0.45)', 2, Math.min(a, rowA(k - 1)));
        });
      }
    });
    const root = k === ROWS.length - 1;
    const gold = root ? after(mid(5, 0.42), 0.8) : 0;
    xs(n).forEach((x) => node(ctx, x, y, root ? 22 : 13, gold ? C.gold : blue ? C.p1 : C.p2,
      {alpha: a, width: root ? 5 : 3, glow: 50 * gold, fill: root ? `rgba(255,209,102,${0.35 * gold})` : C.cell}));
    text(ctx, label, 440, y, {size: 24, align: 'right', color: blue ? C.p1 : C.p2, alpha: a, spacing: 1});
    if (root) {
      text(ctx, `${sign(FACTS.root6.score)} for blue`, 1010, y, {size: 40, font: 'Rounded Bold', align: 'left', color: C.gold, alpha: gold, glow: 20});
    }
  });
  for (const dy of [-22, 0, 22]) node(ctx, 960, 432 + dy, 4, C.dim, {alpha: rowA(3), fill: C.dim, width: 1});
  text(ctx, 'moves 19–20', 440, 820, {size: 24, align: 'right', color: C.dim, alpha: alpha * s.e(5, 0.6, 1.0), spacing: 1});
  const mA = alpha * after(mid(5, 0.55), 0.7);
  text(ctx, 'MINIMAX', 1580, 420, {size: 76, font: 'Display Heavy', color: C.gold, alpha: mA, spacing: 6, glow: 24});
  text(ctx, 'judge every move by', 1580, 490, {size: 30, color: C.ink, alpha: alpha * after(mid(5, 0.7), 0.7)});
  text(ctx, "the opponent's best reply", 1580, 530, {size: 30, color: C.ink, alpha: alpha * after(mid(5, 0.7), 0.7)});
}

// ---------- part 3 ----------
function pruning(ctx, s, mid, after, alpha) {
  const ROOT_P = [960, 200], MY = 450, LY = 730, R = 38, DX = [-165, -55, 55, 165];
  const lx = (n, j) => n.x + DX[j];
  // When each tip is revealed (seconds), or null if alpha-beta never looks.
  const B = 1;
  const reveal = PT.map((n, k) => n.vals.map((_, j) => {
    if (j >= n.seen) return null;
    if (k === 0) return s.at(6) + 1.2 + j * 0.4;
    if (k === B) return mid(6, 0.72);
    return s.at(8) + 0.3 + j * 0.35;
  }));
  const decided = PT.map((n, k) => reveal[k][n.seen - 1] + 0.3);
  const skipP = s.e(7, 0.8, 0.3);
  const doneP = after(s.at(8) + 2.0, 0.7);
  const rootA = alpha * s.e(6, 0.5);

  PT.forEach((n, k) => {
    const winner = n.val > 0;
    const dP = after(decided[k], 0.4);
    const hot = winner && k === 0 ? doneP : 0;
    line(ctx, ROOT_P[0], ROOT_P[1] + R, n.x, MY - R, hot ? C.gold : 'rgba(150,165,230,0.55)', 3 + 4 * hot, alpha * s.e(6, 0.5, 0.2 + k * 0.15));
    n.vals.forEach((v, j) => {
      const r = reveal[k][j];
      const skipped = r == null;
      const fade = skipped ? 1 - 0.75 * skipP : 1;
      // the tip that proves this move can't beat an earlier one
      const red = !skipped && k > 0 && v <= Math.max(...PT.slice(0, k).map((m) => m.val)) ? after(r, 0.4) : 0;
      const ea = alpha * s.e(6, 0.5, 0.4 + k * 0.15) * fade;
      line(ctx, n.x, MY + R, lx(n, j), LY - R, red ? C.bad : 'rgba(150,165,230,0.55)', red ? 3 + 3 * red : 3, ea, skipped && skipP > 0 ? [8, 10] : undefined);
      const shown = skipped ? 0 : after(r, 0.35);
      const col = v > 0 ? C.good : v < 0 ? C.bad : C.ink;
      node(ctx, lx(n, j), LY, R, shown ? col : 'rgba(201,206,232,0.7)', {alpha: ea, width: 4, glow: 25 * red});
      text(ctx, sign(v), lx(n, j), LY + 2, {size: 36, font: 'Rounded Bold', color: col, alpha: ea * shown});
      if (skipped) text(ctx, '?', lx(n, j), LY + 2, {size: 34, font: 'Rounded Bold', color: C.dim, alpha: ea * skipP});
    });
    const verdict = n.val > 0 ? 'wins' : 'loses';
    const vc = n.val > 0 ? C.good : C.bad;
    node(ctx, n.x, MY, R + 4, dP > 0.5 ? vc : C.p2, {alpha: alpha * s.e(6, 0.5, 0.2 + k * 0.15), glow: 30 * dP + 30 * hot});
    text(ctx, String.fromCharCode(65 + k), n.x, MY + 2, {size: 36, font: 'Rounded Bold', alpha: alpha * s.e(6, 0.5, 0.2 + k * 0.15)});
    text(ctx, verdict, n.x - R - 18, MY, {size: 36, font: 'Display Bold', align: 'right', color: vc, alpha: alpha * dP});
  });
  // skipped bracket under B's untouched tips
  const b = PT[B];
  if (b.seen < b.vals.length) {
    const x0 = lx(b, b.seen) - R, x1 = lx(b, b.vals.length - 1) + R;
    line(ctx, x0, LY + 62, x1, LY + 62, C.dim, 3, alpha * skipP);
    text(ctx, 'skipped', (x0 + x1) / 2, LY + 100, {size: 34, font: 'Display Bold', color: C.dim, alpha: alpha * skipP});
  }
  node(ctx, ROOT_P[0], ROOT_P[1], R + 6, doneP > 0.5 ? C.gold : C.p1,
    {alpha: rootA, glow: 50 * doneP, fill: `rgba(255,209,102,${0.25 * doneP})`});
  text(ctx, sign(Math.max(...PT.map((n) => n.val))), ROOT_P[0], ROOT_P[1] + 2, {size: 38, font: 'Rounded Bold', color: C.gold, alpha: alpha * doneP});
  text(ctx, 'blue to move', ROOT_P[0] + 70, ROOT_P[1], {size: 26, align: 'left', color: C.p1, alpha: rootA});
  text(ctx, 'orange replies', 1880, LY, {size: 24, align: 'right', color: C.p2, alpha: rootA, spacing: 1});
  text(ctx, "numbers = blue's final margin", 960, 1035, {size: 26, color: C.dim, alpha: alpha * s.win(6, 8)});
  text(ctx, `skipped ${SKIPPED} of ${TIPS} — same answer`, 960, 1010, {size: 42, color: C.ink, alpha: alpha * s.e(8, 0.6, 2.4)});
}
