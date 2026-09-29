// Reusable game animations built on board.js.
import {clamp, lerp, easeInOut} from './gfx.js';
import {cellsAfter, neighbors, pieceAt, swallowPos} from './board.js';

/** Times at which each of `moves` lands when spread evenly over [t0, t1]. */
export function moveTimes(n, t0, t1) {
  return Array.from({length: n}, (_, k) => t0 + (t1 - t0) * (k / Math.max(1, n - 1)));
}

/** Cells + per-cell appear progress for a game played on schedule `times`. */
export function playback(moves, times, t, rows = 6, popDur = 0.35) {
  const cells = cellsAfter(moves, moves.length, rows);
  const appear = [];
  let placed = 0;
  moves.forEach((m, k) => {
    appear[m] = clamp((t - times[k]) / popDur);
    if (t >= times[k]) placed = k + 1;
  });
  return {cells, appear, placed};
}

/** Override map: hole neighbors spiral in, staggered, progress p in 0..1. */
export function swallow(G, cells, hole, p) {
  const ov = {};
  const ns = neighbors(hole, G.rows).filter((n) => cells[n] !== 0);
  ns.forEach((n, i) => {
    const q = clamp((p - i * 0.08) / (1 - 0.08 * (ns.length - 1)));
    if (q > 0) ov[n] = swallowPos(G, n, hole, q);
  });
  return ov;
}

/** Arc flight between two points, p in 0..1. */
export function fly(from, to, p, lift = 120) {
  const e = easeInOut(p);
  return [lerp(from[0], to[0], e), lerp(from[1], to[1], e) - Math.sin(Math.PI * e) * lift];
}

export {pieceAt};
