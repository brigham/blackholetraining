import {C, text, clamp, easeOut, easeBack, rng, blackHole, line} from '../gfx.js';
import {GAME, geom, drawBoard, piece, neighbors, cellsAfter, isSafe, rc} from '../board.js';

const G = geom(960, 560, 122);
const DEG_COL = {2: '#5ec8e0', 4: C.violet, 6: C.gold};
const CORNERS = [0, 15, 20];
// Lock-in demo from the real game: ply 10 (+6 at cell 19) locks +5 at cell 14.
const LOCK_PLY = 10, LOCKED = 14;

export function render(ctx, s) {
  const {t} = s;
  const empty = new Array(21).fill(0);
  let o = {cells: empty, t};

  // L1: ghost holes flicker anywhere
  if (s.win(1, 2) > 0) {
    const r = rng(Math.floor((t - s.at(1)) / 0.55) + 11);
    const idx = Math.floor(r() * 21);
    const ph = ((t - s.at(1)) / 0.55) % 1;
    o.hole = {idx, s: Math.sin(Math.PI * ph) * 0.8 * s.win(1, 2)};
    text(ctx, 'the hole is wherever nobody played', 960, 1010, {size: 42, color: C.ink, alpha: s.win(1, 2)});
  }
  // L2: degrees
  const dA = s.win(2, 3);
  const labels = {};
  if (dA > 0) {
    for (let i = 0; i < 21; i++) {
      const deg = neighbors(i).length;
      const delay = deg === 2 ? 0.8 : deg === 4 ? 2.6 : 4.4;
      const a = s.e(2, 0.5, delay) * dA;
      labels[i] = {text: String(deg), color: DEG_COL[deg], size: G.R * 0.9, alpha: a, bg: 'rgba(10,12,30,0.9)', glow: 10};
    }
    // spokes from one example of each class
    for (const [ex, delay] of [[15, 0.8], [3, 2.6], [12, 4.4]]) {
      const a = s.e(2, 0.5, delay) * dA * (1 - s.e(2, 0.6, delay + 1.8));
      for (const n of neighbors(ex)) {
        const [x1, y1] = G.pts[ex], [x2, y2] = G.pts[n];
        line(ctx, x1, y1, x2, y2, DEG_COL[neighbors(ex).length], 6, a * 0.9);
      }
    }
    o.labels = labels;
  }
  // L3: pieces grow; a +9 hovers deciding where to go
  const gA = s.win(3, 4);
  if (gA > 0) {
    const cells = cellsAfter(GAME.moves, 16);
    o = {...o, cells, alpha: 1, appear: cells.map((_, i) => clamp(s.e(3, 0.5, 0.1 + (GAME.moves.indexOf(i) / 16) * 1.2)))};
    const empties = [...Array(21).keys()].filter((i) => !cells[i]);
    const hop = (t - s.at(3) - 2) / 1.1;
    if (hop > 0) {
      const a = Math.floor(hop) % empties.length, b = (a + 1) % empties.length;
      const f = easeOut((hop % 1) * 1.6);
      const [x1, y1] = G.pts[empties[a]], [x2, y2] = G.pts[empties[b]];
      const x = x1 + (x2 - x1) * f, y = y1 + (y2 - y1) * f - 70 - Math.sin(Math.PI * f) * 40;
      o.after = () => {
        piece(ctx, x, y, G.R * 1.1, 9, {glow: 1.4, alpha: gA});
        text(ctx, '?', x + G.R * 1.2, y - G.R, {size: 60, color: C.gold, alpha: gA});
      };
    }
    // late pieces glow hot
    text(ctx, 'late pieces are big — and so are the stakes', 960, 1010, {size: 42, alpha: gA});
  }
  // L4: lock-in demo
  const lA = s.win(4, 5);
  if (lA > 0) {
    const before = cellsAfter(GAME.moves, LOCK_PLY);
    const after = cellsAfter(GAME.moves, LOCK_PLY + 1);
    const placeT = s.at(4) + 2.5;
    const placed = t >= placeT;
    const cells = placed ? after : before;
    const mv = GAME.moves[LOCK_PLY];
    const appear = cells.map((_, i) => (i === mv ? clamp((t - placeT) / 0.35) : 1));
    const lockP = clamp((t - placeT - 0.4) / 0.7);
    const ring = {};
    if (!placed) for (const n of neighbors(LOCKED)) if (!before[n]) ring[n] = `rgba(255,209,102,${0.5 + 0.5 * Math.sin(t * 7)})`;
    const dim = {};
    for (let i = 0; i < 21; i++) if (cells[i] && i !== LOCKED && i !== mv) dim[i] = 0.6;
    o = {cells, t, appear, ring, dim, locked: {[LOCKED]: lockP}, alpha: lA};
    text(ctx, placed ? 'locked in: safe forever' : 'one empty neighbor left…', 960, 1010,
      {size: 44, color: placed ? C.good : C.ink, alpha: lA, font: 'Display Bold'});
  }
  // L5: knife fight at ply 17 — orange's four options
  const kA = s.win(5, 6);
  if (kA > 0) o = knife(ctx, s, 17, 5, kA, 'Orange to place 9 — blue\'s final margin for each choice:');
  const fA = s.win(6, null);
  if (fA > 0) o = knife(ctx, s, 19, 6, fA, 'Last move: orange places 10 — and picks the hole.');

  drawBoard(ctx, G, {...o, alpha: (o.alpha ?? 1) * s.e(0, 0.8)});
  o.after?.();
}

function knife(ctx, s, ply, li, a, caption) {
  const cells = cellsAfter(GAME.moves, ply);
  const sc = GAME.plies[ply].scores;
  const best = Math.min(...Object.values(sc));
  const labels = {};
  Object.entries(sc).forEach(([cell, v], k) => {
    const good = v === best;
    const la = s.e(li, 0.4, 1.0 + k * 0.5) * a;
    const txt = ply === 19 ? `−${v}` : `+${v}`;
    labels[cell] = {text: txt, color: good ? C.good : C.bad, size: G.R * 0.72, alpha: la,
      bg: good ? 'rgba(20,60,45,0.95)' : 'rgba(70,16,30,0.95)', glow: 16};
  });
  text(ctx, caption, 960, 1010, {size: 38, alpha: a});
  if (ply === 19) text(ctx, 'orange\'s loss if the hole ends up next door', 960, 1055, {size: 26, color: C.dim, alpha: a});
  return {cells, t: s.t, labels, alpha: a};
}

export function sfx(s) {
  return [{t: s.at(4) + 2.5, kind: 'tick'}, {t: s.at(4) + 2.9, kind: 'lock'}];
}
