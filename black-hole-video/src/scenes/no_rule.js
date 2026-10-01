import {C, text, clamp, easeOut, easeBack, lerp, card, rng, line, bar, fmt} from '../gfx.js';
import {geom, drawBoard, FACTS, cellsAfter, rc, idxOf, neighbors} from '../board.js';

const TW = FACTS.twins;
const TW_CELLS = cellsAfter(TW.moves, TW.moves.length);
const MIRROR = [...Array(21).keys()].map((i) => { const [r, c] = rc(i); return idxOf(r, r - c); });

export function render(ctx, s) {
  const {t} = s;
  // L0: blank strategy card
  const sA = s.win(0, 1);
  if (sA > 0) strategyCard(ctx, s, sA, 0);

  // L1: pairing demo (mirror pairs)
  const pA = s.win(1, 2);
  if (pA > 0) {
    const G = geom(960, 540, 124);
    const draw = s.e(1, 1.2, 1.0);
    for (let i = 0; i < 21; i++) {
      const j = MIRROR[i];
      if (j > i) line(ctx, ...G.pts[i], ...G.pts[j], 'rgba(139,108,255,0.7)', 4, pA * draw, [10, 10]);
    }
    const demo = [[10, 14], [7, 8]];
    const cells = new Array(21).fill(0);
    demo.forEach(([a, b], k) => {
      if (t > s.at(1) + 3 + k * 2) cells[a] = -(k + 1);
      if (t > s.at(1) + 3.8 + k * 2) cells[b] = k + 2;
    });
    const appear = cells.map(() => 1);
    drawBoard(ctx, G, {cells, t, alpha: pA, appear});
    text(ctx, 'they play here → you answer at the partner', 960, 1010, {size: 40, alpha: pA * s.e(1, 0.5, 3)});
  }
  // L2: every pairing fails
  const fA = s.win(2, 3);
  if (fA > 0) {
    const G = geom(700, 540, 110);
    const k = Math.floor((t - s.at(2)) / 0.16);
    const r = rng(1000 + k);
    const open = Math.floor(r() * 21);
    const rest = [...Array(21).keys()].filter((i) => i !== open).sort(() => r() - 0.5);
    drawBoard(ctx, G, {cells: [], t, alpha: fA, ring: {[open]: C.gold}});
    for (let i = 0; i < 20; i += 2) line(ctx, ...G.pts[rest[i]], ...G.pts[rest[i + 1]], 'rgba(139,108,255,0.8)', 3, fA);
    text(ctx, '✗', 700, 520, {size: 400, color: C.bad, alpha: fA * 0.8, glow: 30});
    text(ctx, 'every possible pairing', 1450, 420, {size: 44, font: 'Display Bold', alpha: fA});
    text(ctx, 'all 21 openings', 1450, 490, {size: 44, font: 'Display Bold', alpha: fA * s.e(2, 0.5, 1.5)});
    text(ctx, '0 keep the win', 1450, 620, {size: 80, font: 'Display Heavy', color: C.bad, glow: 20, alpha: fA * s.e(2, 0.5, 3.5)});
  }
  // L3: rules of thumb
  const rA = s.win(3, 5);
  if (rA > 0) {
    ['Play toward the middle', 'Stay near your own pieces', "Don't leave a big piece exposed"].forEach((r, k) => {
      const a = s.e(3, 0.5, 0.8 + k * 1.2) * rA * (k === 0 ? 1 : 1 - s.e(4, 0.5));
      const y = 300 + k * 150 - s.e(4, 0.6) * 120 * (k === 0 ? 1 : 0);
      card(ctx, 460, y - 55, 1000, 110, {alpha: a, stroke: k === 0 && t > s.at(4) ? 'rgba(255,209,102,0.7)' : undefined});
      text(ctx, r, 960, y, {size: 46, font: 'Display Semibold', alpha: a});
    });
  }
  const gA = s.win(4, 5);
  if (gA > 0) {
    const g = s.e(4, 1.2, 0.8);
    text(ctx, 'agrees with perfect play', 460, 560, {size: 36, align: 'left', color: C.dim, alpha: gA});
    bar(ctx, 460, 600, 1000, 50, 0.865 * g, C.good, {alpha: gA});
    text(ctx, `${(86.5 * g).toFixed(1)}%`, 1480, 625, {size: 44, font: 'Rounded Bold', align: 'left', alpha: gA});
    const wa = s.e(4, 0.4, 4.2) * gA;
    text(ctx, 'vs. a perfect opponent:', 960, 780, {size: 40, color: C.dim, alpha: wa});
    text(ctx, 'loses by up to 24', 960, 880, {size: 90, font: 'Display Heavy', color: C.bad, glow: 30, alpha: wa});
  }
  // L6/L7: twins
  const wA = s.win(5, 7);
  if (wA > 0) twins(ctx, s, wA);
  // L8: strategy card fills, then slides aside for the play-well card
  const eA = s.win(7, null);
  if (eA > 0) {
    const slide = s.e(8, 0.8, 0.2);
    ctx.save(); ctx.translate(-420 * slide, 0);
    strategyCard(ctx, s, eA * (1 - 0.5 * slide), s.e(7, 4, 1.5));
    ctx.restore();
    const iA = eA * s.e(9, 0.6);
    if (slide > 0) playWell(ctx, s, eA * slide * (1 - iA));
    if (iA > 0) invite(ctx, s, iA);
  }
}

// L8: you can't play perfectly from rules, but you can play well
function playWell(ctx, s, a) {
  const x = 980, y = 200, w = 860;
  card(ctx, x, y, w, 680, {alpha: a, stroke: 'rgba(94,224,160,0.6)', glow: 'rgba(94,224,160,0.2)'});
  text(ctx, 'HOW TO PLAY WELL', x + w / 2, y + 70, {size: 36, spacing: 6, color: C.good, alpha: a});
  [['early game', 'take the corners'], ['midgame: where the black hole would cost them least', 'take their favorite spot'], ['last 4 circles', 'add it up exactly']].forEach(([when, rule], k) => {
    const ra = s.e(8, 0.5, [5.8, 7.6, 13.5][k]) * a; // as each rule is spoken
    const ry = y + 170 + k * 120;
    text(ctx, `${k + 1}.`, x + 60, ry, {size: 44, font: 'Display Bold', align: 'left', color: C.good, alpha: ra});
    text(ctx, rule, x + 120, ry - 14, {size: 44, font: 'Display Semibold', align: 'left', alpha: ra});
    text(ctx, when, x + 120, ry + 32, {size: 28, align: 'left', color: C.dim, alpha: ra});
  });
  const pa = s.e(8, 0.5, 18.8) * a;
  text(ctx, '≈ 2–3 points behind perfect', x + w / 2, y + 600, {size: 44, font: 'Display Bold', color: C.gold, alpha: pa});
}

// L9: the hints are in the app; blue's second move after a corner opening
function invite(ctx, s, a) {
  const sc = FACTS.patterns.examples['0-4'];
  const G = geom(1400, 500, 100);
  const cells = new Array(21).fill(0); cells[0] = 1; cells[4] = -1;
  const labels = {};
  Object.entries(sc).forEach(([k, v], j) => {
    const la = s.e(9, 0.3, 1 + j * 0.08) * a;
    labels[k] = {text: v > 0 ? `+${v}` : String(v), color: v >= 1 ? '#1a1400' : C.dim, bg: v >= 1 ? C.gold : 'rgba(40,44,80,0.95)',
      size: G.R * 0.8, alpha: la, font: 'Rounded Heavy'};
  });
  drawBoard(ctx, G, {cells, t: s.t, labels, alpha: a});
  text(ctx, 'spot the pattern we missed?', 1400, 1000, {size: 46, font: 'Display Bold', color: C.gold, alpha: a * s.e(9, 0.5, 3)});
}

function strategyCard(ctx, s, a, fill) {
  card(ctx, 560, 170, 800, 740, {alpha: a, glow: 'rgba(255,209,102,0.2)'});
  text(ctx, 'HOW TO WIN AS BLUE', 960, 240, {size: 36, spacing: 6, color: C.gold, alpha: a});
  if (fill <= 0) {
    const blink = Math.floor(s.t * 2) % 2;
    text(ctx, '1.', 620, 320, {size: 40, align: 'left', color: C.dim, alpha: a});
    text(ctx, '▍', 670, 320, {size: 40, align: 'left', color: C.ink, alpha: a * blink});
    return;
  }
  const r = rng(77);
  const rows = Math.floor(fill * 26);
  for (let i = 0; i < rows; i++) {
    let str = '';
    for (let j = 0; j < 5; j++) str += Math.floor(r() * 0xffffff).toString(16).padStart(6, '0') + ' → ' + Math.floor(r() * 21).toString().padStart(2, ' ') + '   ';
    text(ctx, str, 600, 300 + i * 22, {size: 16, font: 'Mono', align: 'left', color: C.dim, alpha: a * 0.9, maxWidth: 720});
  }
  card(ctx, 640, 760, 640, 110, {alpha: a * clamp(fill * 3), fill: 'rgba(10,12,30,0.95)'});
  text(ctx, 'the whole opening book', 960, 815, {size: 48, font: 'Display Bold', color: C.gold, alpha: a * clamp(fill * 3)});
}

function twins(ctx, s, a) {
  const cmp = s.e(6, 0.8, 0.2);
  const G = geom(lerp(960, 600, cmp), 540, 128);
  const labels = {};
  const empties = Object.keys(TW.scores).map(Number);
  empties.forEach((i, k) => {
    const v = TW.scores[i];
    const la = s.e(5, 0.3, 3 + k * 0.18);
    if (la <= 0) return;
    const win = v > 0;
    const faded = cmp > 0 && i !== 15 && i !== 20 ? 1 - 0.8 * cmp : 1;
    labels[i] = {text: win ? '+1' : '0', color: win ? '#1a1400' : C.dim, size: G.R * 0.8, alpha: la * faded,
      bg: win ? C.gold : 'rgba(40,44,80,0.95)', glow: win ? 30 : 0, font: 'Rounded Heavy'};
  });
  const ring = cmp > 0 ? {15: C.gold, 20: C.dim} : {};
  drawBoard(ctx, G, {cells: TW_CELLS, t: s.t, labels, alpha: a, ring});
  text(ctx, 'blue to play 3', G.cx, 110, {size: 40, color: C.p1, alpha: a});
  text(ctx, '17 legal moves · only 1 keeps the win', G.cx, 1010, {size: 42, font: 'Display Bold', alpha: a * s.e(5, 0.5, 6.5) * (1 - cmp)});
  if (cmp > 0) {
    [[15, 'WINS', C.gold, 'bottom-left corner'], [20, 'DRAWS', C.dim, 'bottom-right corner']].forEach(([c, verdict, col, name], k) => {
      const x = 1180, y = 270 + k * 330;
      const ca = s.e(6, 0.5, 0.8 + k * 0.6) * a;
      card(ctx, x, y, 600, 270, {alpha: ca, stroke: col});
      text(ctx, name, x + 40, y + 50, {size: 40, font: 'Display Bold', align: 'left', color: col, alpha: ca});
      ['corner cell', '2 neighbors', '0 pieces touching'].forEach((f, j) => text(ctx, f, x + 40, y + 115 + j * 45, {size: 32, align: 'left', color: C.ink, alpha: ca}));
      text(ctx, verdict, x + 560, y + 200, {size: 56, font: 'Display Heavy', align: 'right', color: col, glow: k ? 0 : 20, alpha: s.e(6, 0.4, 3.5 + k * 0.4) * a});
    });
  }
}

export function sfx(s) {
  return [{t: s.at(4) + 4.2, kind: 'rumble', gain: 0.6}, {t: s.at(5) + 3, kind: 'chime', gain: 0.8},
    {t: s.at(6) + 3.5, kind: 'chime', gain: 0.6}];
}
