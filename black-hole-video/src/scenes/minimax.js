import {C, text, clamp, easeOut, line, chip} from '../gfx.js';

// A tiny illustrative tree: MAX (blue) → MIN (orange) → MAX (blue) → leaves.
const LEAVES = [3, 5, 2, 9, 6, 1, 8, 4, 4, 2, 0, 5];
const nodes = [];
function build(depth, lo, hi, parent) {
  const id = nodes.length;
  const n = {id, depth, parent, kids: [], x: 0, y: 190 + depth * 215};
  nodes.push(n);
  if (depth === 3) { n.leaf = lo; n.val = LEAVES[lo]; n.x = 110 + lo * 130; return id; }
  const k = depth === 0 ? 3 : 2;
  const span = (hi - lo) / k;
  for (let i = 0; i < k; i++) n.kids.push(build(depth + 1, lo + i * span, lo + (i + 1) * span, id));
  n.x = n.kids.reduce((a, c) => a + nodes[c].x, 0) / k;
  return id;
}
build(0, 0, 12, -1);
const isMax = (n) => n.depth % 2 === 0;
// plain minimax values
(function mm(id) {
  const n = nodes[id];
  if (n.leaf != null) return n.val;
  const vs = n.kids.map(mm);
  n.val = isMax(n) ? Math.max(...vs) : Math.min(...vs);
  n.best = n.kids[vs.indexOf(n.val)];
  return n.val;
})(0);
// alpha-beta, left to right: which nodes are never visited
const visited = new Set();
(function ab(id, a, b) {
  const n = nodes[id];
  visited.add(id);
  if (n.leaf != null) return n.val;
  let v = isMax(n) ? -Infinity : Infinity;
  for (const c of n.kids) {
    const cv = ab(c, a, b);
    if (isMax(n)) { v = Math.max(v, cv); a = Math.max(a, v); } else { v = Math.min(v, cv); b = Math.min(b, v); }
    if (a >= b) break;
  }
  return v;
})(0, -Infinity, Infinity);
export const PRUNED = nodes.filter((n) => !visited.has(n.id)).map((n) => n.id);

const R = 38;
export function render(ctx, s) {
  const {t} = s;
  chip(ctx, 'TRICK 1 · MINIMAX', s.e(0, 0.5));
  const build = clamp((t - s.at(1)) / 2.2);
  const revealDepth = (d) => {
    // leaves at L1; depth-2 values at L2+1.5; depth-1 at L2+4.5; root at L3
    if (d === 3) return s.e(1, 0.5, 2.0);
    if (d === 2) return s.e(2, 0.5, 2.8);
    if (d === 1) return s.e(2, 0.5, 6.0);
    return s.e(3, 0.6, 0.6);
  };
  const pruneP = s.e(4, 0.8, 3.0);
  const pathA = s.e(3, 0.6, 1.4) * (1 - pruneP);
  const onPath = new Set();
  for (let id = 0; nodes[id].best != null; id = nodes[id].best) { onPath.add(id); onPath.add(nodes[id].best); }

  for (const n of nodes) {
    if (n.parent < 0) continue;
    const p = nodes[n.parent];
    const vis = clamp(build * 4 - n.depth + 1);
    if (vis <= 0) continue;
    const pr = PRUNED.includes(n.id) ? pruneP : 0;
    const hot = onPath.has(n.id) && onPath.has(p.id) ? pathA : 0;
    line(ctx, p.x, p.y + R, p.x + (n.x - p.x) * vis, p.y + R + (n.y - R - p.y - R) * vis,
      hot ? C.gold : 'rgba(150,165,230,0.5)', hot ? 6 : 3, 1 - 0.8 * pr);
    if (pr > 0) {
      // cut mark
      const mx = (p.x + n.x) / 2, my = (p.y + n.y) / 2;
      line(ctx, mx - 22, my - 10, mx + 22, my + 10, C.bad, 5, pr);
      line(ctx, mx - 22, my + 10, mx + 22, my - 10, C.bad, 5, pr);
    }
  }
  for (const n of nodes) {
    const vis = clamp(build * 4 - n.depth);
    if (vis <= 0) continue;
    const pr = PRUNED.includes(n.id) ? pruneP : 0;
    ctx.save();
    ctx.globalAlpha = vis * (1 - 0.8 * pr);
    const col = n.leaf != null ? '#c9cee8' : isMax(n) ? C.p1 : C.p2;
    ctx.beginPath(); ctx.arc(n.x, n.y, R, 0, Math.PI * 2);
    ctx.fillStyle = C.cell; ctx.fill();
    ctx.lineWidth = 5; ctx.strokeStyle = col;
    if (n.depth === 0) { ctx.shadowColor = C.gold; ctx.shadowBlur = 40 * revealDepth(0); }
    ctx.stroke();
    ctx.restore();
    const va = revealDepth(n.depth) * vis * (1 - 0.8 * pr);
    text(ctx, String(n.val), n.x, n.y + 2, {size: 38, font: 'Rounded Bold', color: n.depth === 0 ? C.gold : C.ink, alpha: va});
  }
  // level labels
  const la = s.e(2, 0.5, 0.3);
  [['BLUE picks MAX', C.p1], ['ORANGE picks MIN', C.p2], ['BLUE picks MAX', C.p1], ['final scores', C.dim]].forEach(([l, col], d) => {
    text(ctx, l, 1840, 190 + d * 215, {size: 26, align: 'right', color: col, alpha: d === 3 ? s.e(1, 0.5, 2) : la, spacing: 2});
  });
  text(ctx, 'value of the start, with perfect play', nodes[0].x, 110, {size: 30, color: C.gold, alpha: s.win(3, 4)});
  const pa = s.e(4, 0.6, 3.0);
  text(ctx, `alpha-beta skipped ${PRUNED.filter((id) => nodes[id].leaf != null).length} of 12 leaves — same answer`, 960, 1010, {size: 40, color: C.ink, alpha: pa});
}
