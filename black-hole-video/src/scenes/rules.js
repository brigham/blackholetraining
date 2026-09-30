import {C, text, card, clamp, easeOut, easeBack, lerp, fmt} from '../gfx.js';
import {GAME, geom, drawBoard, piece, neighbors, pieceAt, rc, swallowed} from '../board.js';
import {moveTimes, swallow, fly} from '../anim.js';
import {existsSync} from 'node:fs';
import {loadImage} from '@napi-rs/canvas';
import {ROOT} from '../timeline.js';

// Book cover shown during the credit line that opens the rules.
const COVER_FILE = `${ROOT}/assets/math-games-with-bad-drawings.jpg`;
const COVER = existsSync(COVER_FILE) ? await loadImage(COVER_FILE) : null;
if (!COVER) console.warn(`rules: ${COVER_FILE} missing; drawing a placeholder book cover`);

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
  const G = mixG(s.e(8, 0.9));
  // board builds row by row
  const cellAlpha = G.pts.map((_, i) => clamp((t - s.at(1) - 0.3 - rc(i)[0] * 0.28) / 0.4));
  const times = moveTimes(20, s.at(3) + 0.8, s.ends[5] - 1.4);
  const landed = times.map((tk) => t >= tk + FLIGHT);
  const cells = new Array(21).fill(0);
  const appear = [];
  GAME.moves.forEach((m, k) => { cells[m] = pieceAt(k); appear[m] = landed[k] ? 1 : 0; });
  const hole = GAME.hole;
  const holeS = clamp((t - s.at(6)) / 1.0);
  const swP = clamp((t - s.at(7) - 1.6) / 2.0);
  const ring = {};
  if (t > s.at(5) + 0.4 && t < s.at(6) + 0.5) ring[hole] = `rgba(255,209,102,${0.5 + 0.5 * Math.sin(t * 6)})`;
  if (t > s.at(7) && swP < 0.05) for (const n of neighbors(hole)) ring[n] = C.bad;

  drawBoard(ctx, G, {cells, appear, t, cellAlpha,
    hole: {idx: hole, s: holeS}, override: swallow(G, cells, hole, swP), ring});

  bookCover(ctx, s);

  // racks
  const rackIn = s.e(2, 0.8) * (1 - s.e(5, 0.6, 1.5));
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
  const stripA = s.win(3, 6, 0.5, 0.6);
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
  const whereA = s.win(4, 5, 0.4, 0.4);
  text(ctx, 'Your only decision: where.', 960, 1010, {size: 44, font: 'Display Semibold', color: C.ink, alpha: whereA});
  const lastA = s.win(5, 6, 0.4, 0.4);
  text(ctx, '20 pieces · 21 cells · 1 left empty', 960, 1010, {size: 44, color: C.ink, alpha: lastA});
  const holeA = s.win(6, 7, 0.4, 0.4);
  text(ctx, 'the black hole', 960, 1010, {size: 52, font: 'Display Bold', color: C.hole, glow: 20, alpha: holeA, spacing: 4});
  const swA = s.win(7, 8, 0.4, 0.4);
  text(ctx, 'neighbors get swallowed', 960, 1010, {size: 44, color: C.ink, alpha: swA});

  // tally
  const tA = s.e(8, 0.6);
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
    const ra = s.e(8, 0.5, d);
    const y = 450 + i * 110;
    text(ctx, label, X + 60, y, {size: 46, align: 'left', color: col, alpha: ra, font: 'Display Bold'});
    text(ctx, `${vals.join(' + ')} = ${sum}`, X + Wd - 60, y, {size: 50, align: 'right', color: C.ink, alpha: ra, font: 'Rounded Bold'});
  });
  const wa = s.e(8, 0.6, 2.0);
  text(ctx, `Blue wins by ${sw.player2 - sw.player1}`, X + Wd / 2, 670, {size: 60, font: 'Display Heavy', color: C.gold, glow: 30, alpha: wa * a});
}

export function sfx(s) {
  const times = moveTimes(20, s.at(3) + 0.8, s.ends[5] - 1.4);
  return [
    ...times.map((t, k) => ({t: t + FLIGHT, kind: 'tick', pitch: k % 2 ? 0.8 : 1})),
    {t: s.at(6), kind: 'rumble'},
    {t: s.at(7) + 1.6, kind: 'whoosh'},
    {t: s.at(8) + 2.0, kind: 'chime'},
  ];
}

// The book cover sits left of the board during the credit (line 0) and line 1, gone before the racks slide in.
function bookCover(ctx, s) {
  const a = s.win(0, 2, 0.6, 0.6);
  if (a <= 0) return;
  const cx = 320, top = 250, maxW = 340, maxH = 470;
  const k = COVER ? Math.min(maxW / COVER.width, maxH / COVER.height) : 1;
  const w = COVER ? COVER.width * k : maxW, h = COVER ? COVER.height * k : maxH;
  const x = cx - w / 2 - (1 - s.e(0, 0.8)) * 60;
  ctx.save();
  ctx.globalAlpha *= a;
  ctx.shadowColor = 'rgba(0,0,0,0.6)'; ctx.shadowBlur = 40; ctx.shadowOffsetY = 12;
  if (COVER) ctx.drawImage(COVER, x, top, w, h);
  else { ctx.fillStyle = '#e9e4d8'; ctx.fillRect(x, top, w, h); }
  ctx.restore();
  if (!COVER) text(ctx, 'book cover', x + w / 2, top + h / 2, {size: 34, color: '#555', alpha: a});
  text(ctx, 'a game by Walter Joris', cx, top - 50, {size: 34, font: 'Display Bold', alpha: a});
  text(ctx, 'popularized in', cx, top + h + 45, {size: 26, color: C.dim, alpha: a});
  text(ctx, 'Math Games with Bad Drawings', cx, top + h + 85, {size: 30, font: 'Display Bold', alpha: a});
  text(ctx, 'Ben Orlin', cx, top + h + 125, {size: 28, color: C.dim, alpha: a});
}
