import {C, text, clamp, easeOut, easeBack, lerp, card, rng, line, glowDot, rrect, bar} from '../gfx.js';
import {GAME, geom, drawBoard, cellsAfter} from '../board.js';

function net(ctx, x, y, a, t, o = {}) {
  // input planes → 3 conv blocks → two heads
  const layers = [[x - 520, 6, 60], [x - 250, 8, 48], [x - 20, 8, 48], [x + 210, 8, 48]];
  layers.forEach(([lx, n, sz], li) => {
    for (let k = n - 1; k >= 0; k--) {
      const off = k * 10;
      ctx.save(); ctx.globalAlpha *= a * clamp((o.build ?? 1) * 5 - li);
      rrect(ctx, lx - sz + off, y - sz - off, sz * 2, sz * 2, 6);
      ctx.fillStyle = li === 0 ? 'rgba(77,163,255,0.22)' : 'rgba(139,108,255,0.22)';
      ctx.strokeStyle = li === 0 ? 'rgba(77,163,255,0.8)' : 'rgba(139,108,255,0.8)';
      ctx.lineWidth = 2; ctx.fill(); ctx.stroke();
      ctx.restore();
    }
    if (li < 3) {
      const pulse = ((t * 1.2 - li * 0.3) % 1 + 1) % 1;
      line(ctx, lx + sz + 80, y, layers[li + 1][0] - 60, y, 'rgba(200,210,255,0.5)', 3, a);
      glowDot(ctx, lerp(lx + sz + 80, layers[li + 1][0] - 60, pulse), y, 16, C.gold, a);
    }
  });
  text(ctx, 'board', x - 470, y + 110, {size: 26, color: C.dim, alpha: a});
  text(ctx, '≈ 55,000 numbers', x - 20, y + 110, {size: 30, color: C.ink, alpha: a * (o.params ?? 0)});
  // heads
  const hx = x + 470;
  const ha = a * clamp((o.build ?? 1) * 5 - 4);
  line(ctx, x + 300, y, hx - 40, y - 110, 'rgba(200,210,255,0.5)', 3, ha);
  line(ctx, x + 300, y, hx - 40, y + 110, 'rgba(200,210,255,0.5)', 3, ha);
  const G = geom(hx + 70, y - 130, 30);
  const heat = {};
  const r = rng(3);
  for (let i = 0; i < 21; i++) {
    const h = r() ** 3;
    heat[i] = {text: '', bg: `rgba(255,209,102,${0.1 + 0.9 * h})`, alpha: ha, glow: h > 0.6 ? 12 : 0};
  }
  drawBoard(ctx, G, {cells: [], t, labels: heat, alpha: ha, frame: 0});
  text(ctx, 'good moves?', hx + 70, y - 20, {size: 26, color: C.gold, alpha: ha});
  bar(ctx, hx - 20, y + 110, 200, 26, 0.5 + 0.2 * Math.sin(t * 1.3), C.p1, {alpha: ha, color2: C.p2});
  text(ctx, 'who\'s winning?', hx + 80, y + 170, {size: 26, color: C.dim, alpha: ha});
}

export function render(ctx, s) {
  const {t} = s;
  // L0: net assembles
  const n0 = s.win(0, 1);
  if (n0 > 0) net(ctx, 900, 540, n0, t, {build: s.e(0, 2.5), params: 0});
  // L1: self-play loop
  const sA = s.win(1, 3);
  if (sA > 0) {
    const k = Math.floor((t - s.at(1)) * 4) % 21;
    const cells = cellsAfter(GAME.moves, Math.min(20, k));
    drawBoard(ctx, geom(560, 520, 80), {cells, t, alpha: sA});
    drawBoard(ctx, geom(1360, 520, 80), {cells: cellsAfter(GAME.moves, Math.min(20, (k + 9) % 21)), t, alpha: sA});
    text(ctx, 'vs', 960, 520, {size: 60, font: 'Display Light', color: C.dim, alpha: sA});
    text(ctx, 'reinforcement learning: play itself, learn from the final score', 960, 150, {size: 40, alpha: sA});
    // L2: reflex
    const rA = s.win(2, 3);
    if (rA > 0) {
      const flash = Math.sin((t - s.at(2)) * 5) > 0.7;
      card(ctx, 660, 820, 600, 150, {alpha: rA, stroke: C.bad});
      text(ctx, 'REFLEX: see → move', 960, 870, {size: 44, font: 'Display Bold', alpha: rA});
      text(ctx, 'no thinking ahead', 960, 930, {size: 32, color: flash ? C.bad : C.dim, alpha: rA});
    }
  }
  // L3: answer key
  const kA = s.win(3, 4);
  if (kA > 0) {
    const pop = easeBack(s.p(3, 0.6, 0.8));
    card(ctx, 960 - 300 * pop, 300, 600 * pop, 420, {alpha: kA, glow: 'rgba(255,209,102,0.6)', stroke: C.gold});
    text(ctx, 'ANSWER KEY', 960, 380, {size: 40, spacing: 8, color: C.gold, alpha: kA * pop});
    text(ctx, 'the opening book', 960, 450, {size: 36, alpha: kA * pop});
    text(ctx, '432,272 positions · every move scored exactly', 960, 520, {size: 28, color: C.dim, alpha: kA * pop});
    text(ctx, 'why rediscover it?', 960, 640, {size: 44, font: 'Display Bold', alpha: kA * s.e(3, 0.5, 2.5)});
  }
  // L4: distilled net
  const dA = s.win(4, 5);
  if (dA > 0) {
    net(ctx, 900, 560, dA, t, {build: 1, params: s.e(4, 0.5, 2)});
    text(ctx, 'imitate the book', 960, 200, {size: 50, font: 'Display Bold', color: C.gold, alpha: dA});
  }
  // L5: MCTS
  const mA = s.win(5, 6);
  if (mA > 0) mcts(ctx, s, mA);
  // L6: 214 KB in a browser
  const bA = s.win(6, null);
  if (bA > 0) {
    card(ctx, 360, 220, 1200, 680, {alpha: bA, fill: 'rgba(20,24,52,0.9)'});
    for (let i = 0; i < 3; i++) glowDot(ctx, 400 + i * 34, 256, 12, ['#ff5f57', '#febc2e', '#28c840'][i], bA);
    rrect(ctx, 520, 240, 700, 34, 17); ctx.save(); ctx.globalAlpha = bA; ctx.fillStyle = 'rgba(255,255,255,0.08)'; ctx.fill(); ctx.restore();
    text(ctx, 'black hole — play vs Singularity', 870, 258, {size: 20, color: C.dim, alpha: bA});
    drawBoard(ctx, geom(760, 600, 78), {cells: cellsAfter(GAME.moves, 11), t, alpha: bA});
    const pop = easeBack(s.p(6, 0.5, 1.2));
    ctx.save(); ctx.translate(1290, 560); ctx.scale(pop, pop);
    text(ctx, '214 KB', 0, 0, {size: 110, font: 'Display Heavy', color: C.gold, glow: 30, alpha: bA});
    ctx.restore();
    text(ctx, 'net + search + exact solver, in WebAssembly', 1290, 660, {size: 28, color: C.dim, alpha: bA * s.e(6, 0.5, 1.6)});
  }
}

function mcts(ctx, s, a) {
  const g = clamp((s.t - s.at(5) - 0.3) / 9);
  const LINE_Y = 640;
  const r = rng(12);
  // Lopsided search tree: each node's "promise" w decides how deep it's explored.
  const nodes = [], edges = [];
  const grow = (x, y, x0, x1, w, d, parent) => {
    const n = {x, y, w, d, order: d * 10 + r()};
    nodes.push(n);
    if (parent) edges.push([parent, n]);
    const k = d === 0 ? 5 : w > 0.55 ? 3 : w > 0.25 ? 2 : 0;
    if (d >= 7 || k === 0) return;
    const ws = Array.from({length: k}, (_, j) => w * (j === 0 ? 0.92 : 0.2 + r() * 0.35));
    // strongest child in the middle
    const orderIdx = k === 5 ? [3, 1, 0, 2, 4] : k === 3 ? [1, 0, 2] : [0, 1];
    const span = (x1 - x0) / k;
    orderIdx.forEach((wi, j) => {
      const cx0 = x0 + j * span;
      grow(cx0 + span / 2, y + 95, cx0, cx0 + span, ws[wi], d + 1, n);
    });
  };
  grow(960, 180, 180, 1740, 1, 0, null);
  nodes.sort((p, q) => p.order - q.order);
  const shown = new Set(nodes.slice(0, Math.floor(g * nodes.length)));
  for (const [p, c] of edges) if (shown.has(c)) line(ctx, p.x, p.y, c.x, c.y, c.y > LINE_Y ? C.gold : `rgba(139,108,255,${0.3 + 0.6 * c.w})`, 1 + 6 * c.w, a);
  for (const n of shown) glowDot(ctx, n.x, n.y, 8 + 24 * n.w, n.y > LINE_Y ? C.gold : C.violet, a);
  line(ctx, 200, LINE_Y, 1720, LINE_Y, C.gold, 2, a * s.e(5, 0.5, 5), [12, 10]);
  text(ctx, '12 empty cells left → exact solver takes over', 1720, LINE_Y + 40, {size: 30, color: C.gold, align: 'right', alpha: a * s.e(5, 0.5, 5)});
  text(ctx, 'Monte Carlo tree search: dig deeper where it looks promising', 960, 110, {size: 38, alpha: a});
}
