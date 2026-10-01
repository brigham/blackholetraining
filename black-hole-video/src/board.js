// Board geometry, game helpers and board rendering.
//
// Rules come from the shared pure model in black-hole-board (the same one the
// web app uses) rather than a new copy: neighbors via `around`, final scoring
// via `Board.scores()`, safety via `Board.isSafe()`.
import {readFileSync} from 'node:fs';
import {Board, around} from '../../black-hole-board/dist/game.js';
import {C, clamp, easeBack, easeOut, lerp, blackHole, text} from './gfx.js';
import {ROOT} from './timeline.js';

export const FACTS = JSON.parse(readFileSync(`${ROOT}/data/facts.json`, 'utf8'));

// ---------- indices ----------
export const cellCount = (rows) => rows * (rows + 1) / 2;
export function rc(idx) {
  let r = 0;
  while ((r + 1) * (r + 2) / 2 <= idx) r++;
  return [r, idx - r * (r + 1) / 2];
}
export const idxOf = (r, c) => r * (r + 1) / 2 + c;
export const pieceAt = (ply) => (ply % 2 === 0 ? ply / 2 + 1 : -((ply - 1) / 2 + 1));
export function neighbors(idx, rows = 6) {
  const [r, c] = rc(idx);
  return [...around(r, c, rows)].map((n) => idxOf(n.row, n.col));
}
export function cellsAfter(moves, k, rows = 6) {
  const cells = new Array(cellCount(rows)).fill(0);
  for (let p = 0; p < k; p++) cells[moves[p]] = pieceAt(p);
  return cells;
}
function toBoard(cells, rows) {
  const grid = [];
  for (let r = 0; r < rows; r++) grid.push(Array.from({length: r + 1}, (_, c) => cells[idxOf(r, c)]));
  return new Board(rows, grid, cells.filter((v) => v !== 0).length, true);
}
export function isSafe(cells, idx, rows = 6) {
  const [r, c] = rc(idx);
  return toBoard(cells, rows).isSafe(r, c);
}
/** Points each player LOST to the hole at game end: {player1, player2}. */
export function swallowed(cells, rows = 6) {
  // Board.scores() reports points *earned*, i.e. the opponent's swallowed total.
  const earned = toBoard(cells, rows).scores();
  return {player1: earned.player2, player2: earned.player1};
}

// The perfectly played game (seeded tie-breaks among optimal moves).
export const GAME = FACTS.perfectGame;
{
  const s = swallowed(GAME.cells);
  if (s.player2 - s.player1 !== 1) throw new Error(`perfect game should end +1, got ${JSON.stringify(s)}`);
}

// ---------- geometry ----------
/** Geometry for a board centered at (cx, cy) with cell spacing d. */
export function geom(cx, cy, d, rows = 6) {
  const pts = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c <= r; c++) {
      pts.push([cx + (c - r / 2) * d, cy + (r - (rows - 1) / 2) * d * 0.866]);
    }
  }
  return {cx, cy, d, rows, pts, R: d * 0.4, n: pts.length};
}

// ---------- drawing ----------
export function piece(ctx, x, y, r, v, o = {}) {
  const {alpha = 1, scale = 1, glow = 0.6, label = true, locked = 0} = o;
  if (alpha <= 0 || scale <= 0) return;
  const p1 = v > 0;
  const R = r * scale;
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.shadowColor = p1 ? C.p1 : C.p2;
  ctx.shadowBlur = R * glow;
  const g = ctx.createRadialGradient(x - R * 0.35, y - R * 0.4, R * 0.1, x, y, R);
  g.addColorStop(0, p1 ? C.p1Hi : C.p2Hi);
  g.addColorStop(0.55, p1 ? C.p1 : C.p2);
  g.addColorStop(1, p1 ? C.p1Lo : C.p2Lo);
  ctx.beginPath(); ctx.arc(x, y, R, 0, Math.PI * 2);
  ctx.fillStyle = g; ctx.fill();
  ctx.shadowBlur = 0;
  if (label) {
    ctx.font = `${Math.round(R * (Math.abs(v) >= 10 ? 0.82 : 0.95))}px "Rounded Heavy"`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(0,0,0,0.25)';
    ctx.fillText(String(Math.abs(v)), x + R * 0.03, y + R * 0.08);
    ctx.fillStyle = '#fff';
    ctx.fillText(String(Math.abs(v)), x, y + R * 0.04);
  }
  if (locked > 0) {
    ctx.globalAlpha *= locked;
    ctx.beginPath();
    // a sweep of exactly 2π draws nothing in @napi-rs/canvas, so stop just short
    ctx.arc(x, y, R * (1.28 - 0.1 * locked), -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(easeOut(locked), 0.9999));
    ctx.strokeStyle = C.good; ctx.lineWidth = R * 0.12; ctx.lineCap = 'round';
    ctx.shadowColor = C.good; ctx.shadowBlur = 16;
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Draw a board.
 * o.cells     values per cell (0 = empty)
 * o.appear    per-cell 0..1 appear progress for pieces (default 1)
 * o.cellAlpha per-cell alpha for empty sockets (default 1), or number
 * o.hole      {idx, s} black hole strength at a cell
 * o.override  {idx: {x, y, scale, alpha}} piece position overrides (swallowing)
 * o.labels    {idx: {text, color, size}} text drawn on empty cells
 * o.ring      {idx: color} highlight ring on a cell
 * o.locked    {idx: 0..1}
 * o.dim       {idx: 0..1} dim a piece
 */
export function drawBoard(ctx, G, o = {}) {
  const {cells = [], t = 0, alpha = 1, appear = [], hole, override = {}, labels = {}, ring = {},
    locked = {}, dim = {}, frame = 1} = o;
  if (alpha <= 0) return;
  ctx.save();
  ctx.globalAlpha *= alpha;
  // frame: soft triangle plate
  if (frame > 0) {
    const [top] = G.pts;
    const bl = G.pts[G.n - G.rows], br = G.pts[G.n - 1];
    const pad = G.d * 0.78;
    ctx.save();
    ctx.globalAlpha *= frame;
    ctx.beginPath();
    ctx.moveTo(top[0], top[1] - pad * 1.15);
    ctx.lineTo(br[0] + pad, br[1] + pad * 0.62);
    ctx.lineTo(bl[0] - pad, bl[1] + pad * 0.62);
    ctx.closePath();
    ctx.lineJoin = 'round';
    ctx.lineWidth = G.d * 0.28;
    ctx.strokeStyle = 'rgba(40,48,110,0.35)';
    ctx.stroke();
    ctx.fillStyle = 'rgba(14,18,46,0.55)';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(140,160,255,0.22)';
    ctx.stroke();
    ctx.restore();
  }
  // sockets
  for (let i = 0; i < G.n; i++) {
    const [x, y] = G.pts[i];
    const a = typeof o.cellAlpha === 'number' ? o.cellAlpha : (o.cellAlpha?.[i] ?? 1);
    if (a <= 0) continue;
    ctx.save();
    ctx.globalAlpha *= a;
    ctx.beginPath(); ctx.arc(x, y, G.R, 0, Math.PI * 2);
    ctx.fillStyle = C.cell; ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = C.cellEdge; ctx.stroke();
    ctx.restore();
    if (ring[i]) {
      ctx.save();
      ctx.beginPath(); ctx.arc(x, y, G.R * 1.18, 0, Math.PI * 2);
      ctx.strokeStyle = ring[i]; ctx.lineWidth = G.R * 0.12;
      ctx.shadowColor = ring[i]; ctx.shadowBlur = 20;
      ctx.stroke();
      ctx.restore();
    }
  }
  if (hole && hole.s > 0) {
    const [x, y] = G.pts[hole.idx];
    blackHole(ctx, x, y, G.R * 0.78 * (hole.scale ?? 1), t, hole.s);
  }
  // pieces
  for (let i = 0; i < G.n; i++) {
    const v = cells[i];
    if (!v) continue;
    const ap = appear[i] ?? 1;
    if (ap <= 0) continue;
    const ov = override[i];
    const [x, y] = ov ? [ov.x, ov.y] : G.pts[i];
    const drop = (1 - easeOut(ap)) * -G.d * 0.5;
    piece(ctx, x, y + (ov ? 0 : drop), G.R, v, {
      scale: (ov?.scale ?? 1) * easeBack(ap), alpha: (ov?.alpha ?? 1) * clamp(ap * 2) * (1 - 0.7 * (dim[i] ?? 0)),
      locked: locked[i] ?? 0,
    });
  }
  // labels on cells
  for (const [k, l] of Object.entries(labels)) {
    const [x, y] = G.pts[k];
    if ((l.alpha ?? 1) <= 0) continue;
    if (l.bg) {
      ctx.save();
      ctx.globalAlpha *= l.alpha ?? 1;
      ctx.beginPath(); ctx.arc(x, y, G.R * (l.scale ?? 1), 0, Math.PI * 2);
      ctx.fillStyle = l.bg; ctx.shadowColor = l.color; ctx.shadowBlur = l.glow ?? 0; ctx.fill();
      ctx.restore();
    }
    text(ctx, l.text, x, y + 2, {size: l.size ?? G.R * 0.8, font: l.font ?? 'Rounded Bold', color: l.color ?? C.ink,
      alpha: l.alpha ?? 1, glow: l.glow ?? 0});
  }
  ctx.restore();
}

/** Positions for pieces spiraling into a hole; p in 0..1. */
export function swallowPos(G, idx, holeIdx, p, spin = 1) {
  const [hx, hy] = G.pts[holeIdx];
  const [x, y] = G.pts[idx];
  const dx = x - hx, dy = y - hy;
  const r0 = Math.hypot(dx, dy), a0 = Math.atan2(dy, dx);
  const e = p * p;
  const r = r0 * (1 - e);
  const a = a0 + spin * 2.4 * e;
  return {x: hx + Math.cos(a) * r, y: hy + Math.sin(a) * r, scale: lerp(1, 0.05, e), alpha: 1 - smoothEnd(p)};
}
const smoothEnd = (p) => clamp((p - 0.75) / 0.25);

// ---------- symmetry (D3), same construction as scripts/extract_data.py ----------
export function symMaps(rows = 6) {
  const n = cellCount(rows);
  const bary = Array.from({length: n}, (_, i) => { const [r, c] = rc(i); return [r - c, c, rows - 1 - r]; });
  const key = (b) => b.join(',');
  const from = new Map(bary.map((b, i) => [key(b), i]));
  const perms = [[0, 1, 2], [1, 2, 0], [2, 0, 1], [1, 0, 2], [0, 2, 1], [2, 1, 0]];
  return perms.map((p) => bary.map((b) => from.get(key(p.map((k) => b[k])))));
}
export function applySym(cells, map) {
  const out = new Array(cells.length).fill(0);
  cells.forEach((v, i) => { out[map[i]] = v; });
  return out;
}
