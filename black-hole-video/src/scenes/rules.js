import {C, text, card, clamp, easeOut, easeBack, lerp, fmt} from '../gfx.js';
import {GAME, geom, drawBoard, piece, neighbors, pieceAt, rc, swallowed} from '../board.js';
import {moveTimes, swallow, fly} from '../anim.js';

const G0 = geom(960, 575, 120), G1 = geom(560, 575, 120);
const mixG = (k) => ({...G0, pts: G0.pts.map(([x, y], i) => [x + (G1.pts[i][0] - x) * k, y])});
const RACK = {1: [210, 300], [-1]: [1710, 300]};

function rackPos(v) {
  const k = Math.abs(v) - 1;
  const [x, y] = RACK[v > 0 ? 1 : -1];
  return [x + (k % 2) * 92 - 46, y + Math.floor(k / 2) * 92];
}

const FLIGHT = 0.42;

export function render(ctx, s) {
  const {t} = s;
  const G = mixG(s.e(7, 0.9));
  // board builds row by row
  const cellAlpha = G.pts.map((_, i) => clamp((t - s.at(0) - 0.3 - rc(i)[0] * 0.28) / 0.4));
  const times = moveTimes(20, s.at(2) + 0.8, s.ends[4] - 1.4);
  const landed = times.map((tk) => t >= tk + FLIGHT);
  const cells = new Array(21).fill(0);
  const appear = [];
  GAME.moves.forEach((m, k) => { cells[m] = pieceAt(k); appear[m] = landed[k] ? 1 : 0; });
  const hole = GAME.hole;
  const holeS = clamp((t - s.at(5)) / 1.0);
  const swP = clamp((t - s.at(6) - 1.6) / 2.0);
  const ring = {};
  if (t > s.at(4) + 0.4 && t < s.at(5) + 0.5) ring[hole] = `rgba(255,209,102,${0.5 + 0.5 * Math.sin(t * 6)})`;
  if (t > s.at(6) && swP < 0.05) for (const n of neighbors(hole)) ring[n] = C.bad;

  drawBoard(ctx, G, {cells, appear, t, cellAlpha,
    hole: {idx: hole, s: holeS}, override: swallow(G, cells, hole, swP), ring});

  // racks
  const rackIn = s.e(1, 0.8) * (1 - s.e(4, 0.6, 1.5));
  if (rackIn > 0) {
    for (const side of [1, -1]) {
      const [rx, ry] = RACK[side];
      const slide = (1 - rackIn) * 300 * (side > 0 ? -1 : 1);
      ctx.save(); ctx.translate(slide, 0);
      text(ctx, side > 0 ? 'BLUE' : 'ORANGE', rx, ry - 90, {size: 30, spacing: 6, color: side > 0 ? C.p1 : C.p2, alpha: rackIn});
      for (let v = 1; v <= 10; v++) {
        const pv = v * side;
        const k = 2 * (v - 1) + (side > 0 ? 0 : 1);
        if (t >= times[k]) continue; // left the rack
        const [x, y] = rackPos(pv);
        piece(ctx, x, y, 36, pv, {alpha: rackIn, glow: 0.3});
      }
      ctx.restore();
    }
  }
  // flying pieces
  GAME.moves.forEach((m, k) => {
    const p = (t - times[k]) / FLIGHT;
    if (p < 0 || p >= 1) return;
    const [x, y] = fly(rackPos(pieceAt(k)), G.pts[m], p, 160);
    piece(ctx, x, y, lerp(36, G.R, easeOut(p)), pieceAt(k), {glow: 1});
  });

  // turn-order strip
  const stripA = s.win(2, 5, 0.5, 0.6);
  if (stripA > 0) {
    const cur = times.filter((tk) => t >= tk).length;
    for (let k = 0; k < 20; k++) {
      const x = 960 + (k - 9.5) * 62, y = 88;
      const v = pieceAt(k);
      const active = k === cur;
      piece(ctx, x, y, active ? 25 : 21, v, {alpha: stripA * (k < cur ? 0.25 : 1), glow: active ? 1.2 : 0.2});
    }
    text(ctx, 'strict order: blue 1 → orange 1 → blue 2 → orange 2 → … → orange 10', 960, 138, {size: 26, color: C.dim, alpha: stripA});
  }
  // "where"
  const whereA = s.win(3, 4, 0.4, 0.4);
  text(ctx, 'Your only decision: where.', 960, 1010, {size: 44, font: 'Display Semibold', color: C.ink, alpha: whereA});
  const lastA = s.win(4, 5, 0.4, 0.4);
  text(ctx, '20 pieces · 21 cells · 1 left empty', 960, 1010, {size: 44, color: C.ink, alpha: lastA});
  const holeA = s.win(5, 6, 0.4, 0.4);
  text(ctx, 'the black hole', 960, 1010, {size: 52, font: 'Display Bold', color: C.hole, glow: 20, alpha: holeA, spacing: 4});
  const swA = s.win(6, 7, 0.4, 0.4);
  text(ctx, 'neighbors get swallowed', 960, 1010, {size: 44, color: C.ink, alpha: swA});

  // tally
  const tA = s.e(7, 0.6);
  if (tA > 0) tally(ctx, s, tA);
}

function tally(ctx, s, a) {
  const ns = neighbors(GAME.hole).map((n) => GAME.cells[n]);
  const b = ns.filter((v) => v > 0), o = ns.filter((v) => v < 0).map(Math.abs);
  const sw = swallowed(GAME.cells);
  const rows = [
    ['Blue lost', b, sw.player1, C.p1, 0.2],
    ['Orange lost', o, sw.player2, C.p2, 0.9],
  ];
  const X = 1080, Wd = 720;
  card(ctx, X, 360, Wd, 380, {alpha: a});
  rows.forEach(([label, vals, sum, col, d], i) => {
    const ra = s.e(7, 0.5, d);
    const y = 450 + i * 110;
    text(ctx, label, X + 60, y, {size: 46, align: 'left', color: col, alpha: ra, font: 'Display Bold'});
    text(ctx, `${vals.join(' + ')} = ${sum}`, X + Wd - 60, y, {size: 50, align: 'right', color: C.ink, alpha: ra, font: 'Rounded Bold'});
  });
  const wa = s.e(7, 0.6, 2.0);
  text(ctx, `Blue wins by ${sw.player2 - sw.player1}`, X + Wd / 2, 670, {size: 60, font: 'Display Heavy', color: C.gold, glow: 30, alpha: wa * a});
}

export function sfx(s) {
  const times = moveTimes(20, s.at(2) + 0.8, s.ends[4] - 1.4);
  return [
    ...times.map((t, k) => ({t: t + FLIGHT, kind: 'tick', pitch: k % 2 ? 0.8 : 1})),
    {t: s.at(5), kind: 'rumble'},
    {t: s.at(6) + 1.6, kind: 'whoosh'},
    {t: s.at(7) + 2.0, kind: 'chime'},
  ];
}
