import {C, text, clamp, easeBack, card, line} from '../gfx.js';
import {geom, drawBoard, FACTS} from '../board.js';

const P = FACTS.patterns;
const REPLIES = P.replies;
const EX = P.examples;
const BY = P.byOpening;
const pct = (x) => Math.round(x * 100);
// the four "kinds" of opening shown side by side (cell 7 is the other middle orbit: also 0 traps)
const KINDS = [[0, 'corner'], [1, 'beside a corner'], [3, 'middle of an edge'], [4, 'the middle']];

/** progress through line i's narration, 0..1 */
const frac = (s, i) => clamp((s.t - s.cues[i]) / (s.ends[i] - s.cues[i]));

const cellsOf = (placed) => {
  const cells = new Array(21).fill(0);
  for (const [i, v] of placed) cells[i] = v;
  return cells;
};

function valueLabels(G, scores, {alpha = 1, stagger = () => 1, kind = 'blue'} = {}) {
  const labels = {};
  for (const [k, v] of Object.entries(scores)) {
    const a = alpha * stagger(Number(k));
    if (a <= 0) continue;
    // kind 'orange': orange is choosing, +1 is par and +2 a mistake.
    // kind 'blue': blue is choosing, +1 keeps the win and 0 only draws.
    const hot = kind === 'orange' ? v > 1 : v >= 1;
    const bg = kind === 'orange' ? (hot ? C.bad : 'rgba(40,44,80,0.95)') : (hot ? C.gold : 'rgba(40,44,80,0.95)');
    const color = hot ? (kind === 'orange' ? '#fff' : '#1a1400') : C.dim;
    labels[k] = {text: v > 0 ? `+${v}` : String(v), color, bg, size: G.R * 0.8, alpha: a, glow: hot ? 24 : 0,
      font: 'Rounded Heavy'};
  }
  return labels;
}

export function render(ctx, s) {
  const {t} = s;

  // L0/L1: corner opening, orange's replies
  const cA = s.win(0, 2);
  if (cA > 0) {
    const G = geom(960, 560, 124);
    const sc = REPLIES[0];
    const order = Object.keys(sc).map(Number).sort((a, b) => a - b);
    const labels = valueLabels(G, sc, {
      alpha: cA, kind: 'orange',
      // par replies first, then the four mistakes pop in last
      stagger: (k) => sc[k] > 1 ? s.e(0, 0.3, 1.6 + 2.6 + [6, 7, 8, 9].indexOf(k) * 0.3)
        : s.e(0, 0.3, 1.6 + order.filter((i) => sc[i] === 1).indexOf(k) * 0.16),
    });
    drawBoard(ctx, G, {cells: cellsOf([[0, 1]]), t, alpha: cA, appear: {0: s.p(0, 0.5, 0.2)}, labels});
    text(ctx, 'blue opens in a corner · value if orange replies here', 960, 90, {size: 38, color: C.dim, alpha: cA});
    const lA = s.e(1, 0.8, 0.3 + 0.35 * (s.ends[1] - s.cues[1])) * cA;
    if (lA > 0) {
      // dashes between the four cells (not over their labels), drawn left to right
      const y = G.pts[6][1], gap = G.R * 1.08;
      const xs = [G.pts[6][0] - G.d * 0.75, ...[6, 7, 8, 9].flatMap((i) => [G.pts[i][0] - gap, G.pts[i][0] + gap]), G.pts[9][0] + G.d * 0.75];
      const reach = lerpX(xs[0], xs.at(-1), lA);
      for (let k = 0; k < xs.length; k += 2) {
        if (xs[k] < reach) line(ctx, xs[k], y, Math.min(xs[k + 1], reach), y, C.bad, 5, cA * 0.8);
      }
    }
    text(ctx, 'every cell 3 steps from blue, and nothing else', 960, 1010,
      {size: 44, font: 'Display Bold', color: C.bad, alpha: cA * s.e(1, 0.5, 0.55 * (s.ends[1] - s.cues[1]))});
  }

  // L2: the four kinds of opening
  const kA = s.win(2, 3);
  if (kA > 0) {
    const dur = s.ends[2] - s.cues[2];
    KINDS.forEach(([o, name], k) => {
      const a = kA * s.e(2, 0.5, [0, 0.05, 0.35, 0.72][k] * dur);
      if (a <= 0) return;
      const G = geom(300 + k * 440, 520, 62);
      const traps = Object.entries(REPLIES[o]).filter(([, v]) => v > 1);
      const labels = {};
      traps.forEach(([i], j) => {
        const la = s.e(2, 0.3, [0, 0.05, 0.35, 0.72][k] * dur + 0.5 + j * 0.2);
        labels[i] = {text: '+2', color: '#fff', bg: C.bad, size: G.R * 0.8, alpha: a * la, glow: 16, font: 'Rounded Heavy',
          scale: easeBack(la)};
      });
      drawBoard(ctx, G, {cells: cellsOf([[o, 1]]), t, alpha: a, labels});
      text(ctx, name, G.cx, 800, {size: 38, font: 'Display Bold', alpha: a});
      text(ctx, `${traps.length} bad ${traps.length === 1 ? 'reply' : 'replies'}`, G.cx, 855,
        {size: 36, color: traps.length ? C.bad : C.good, alpha: a});
    });
    text(ctx, "orange's bad first replies, by where blue opens", 960, 150, {size: 40, color: C.dim, alpha: kA});
  }

  // L3/L4: blue's second move after a corner opening: one patch of draws, then none
  const bA = s.win(3, 5);
  if (bA > 0) {
    const G = geom(960, 560, 118);
    const swap = s.e(4, 0.6, 0.55 * (s.ends[4] - s.cues[4]));
    const o = swap > 0.5 ? 17 : 4;
    const sc = EX[`0-${o}`];
    const fade = swap > 0 ? Math.abs(swap - 0.5) * 2 : 1;
    const labels = valueLabels(G, sc, {alpha: bA * fade * s.e(3, 0.6, 0.8), kind: 'blue'});
    const ring = {};
    if (o === 4) for (const [k, v] of Object.entries(sc)) if (v < 1) ring[k] = C.violet;
    drawBoard(ctx, G, {cells: cellsOf([[0, 1], [o, -1]]), t, alpha: bA, labels, ring,
      appear: {[o]: o === 4 ? s.p(3, 0.5, 0.2) : clamp((swap - 0.5) * 2)}});
    text(ctx, "blue's second move · value of each cell", 960, 90, {size: 38, color: C.dim, alpha: bA});
    const patch = pct(P.onePatch.onePatch / P.onePatch.positions);
    text(ctx, `the draws form one patch: ${patch}% of the time`, 960, 1010,
      {size: 44, font: 'Display Bold', color: C.violet, alpha: bA * s.e(3, 0.5, 0.6 * (s.ends[3] - s.cues[3])) * (1 - s.e(4, 0.4))});
    text(ctx, `after a corner: ${pct(BY[0].blue2Bad)}% of moves are mistakes`, 960, 1010,
      {size: 44, font: 'Display Bold', color: C.ink, alpha: bA * s.e(4, 0.5, 0.1) * (1 - swap)});
    text(ctx, '19 of 19 moves keep the win', 960, 1010, {size: 48, font: 'Display Bold', color: C.gold, glow: 20, alpha: bA * swap});
  }

  // L5: middle opening: 18 of 19 draw
  const mA = s.win(5, 6);
  if (mA > 0) {
    const G = geom(960, 560, 118);
    const sc = EX['4-11'];
    const order = Object.keys(sc).map(Number);
    const labels = valueLabels(G, sc, {alpha: mA, kind: 'blue', stagger: (k) => s.e(5, 0.3, 0.8 + order.indexOf(k) * 0.12)});
    const lone = Object.keys(sc).find((k) => sc[k] >= 1);
    drawBoard(ctx, G, {cells: cellsOf([[4, 1], [11, -1]]), t, alpha: mA, labels,
      ring: s.p(5, 0.1, 0.75 * (s.ends[5] - s.cues[5])) > 0 ? {[lone]: C.gold} : {}});
    text(ctx, 'blue opens in the middle', 960, 90, {size: 38, color: C.dim, alpha: mA});
    text(ctx, '18 of 19 moves only draw', 960, 1010, {size: 46, font: 'Display Bold', color: C.ink, alpha: mA * s.e(5, 0.5, 0.45 * (s.ends[5] - s.cues[5]))});
  }

  // L6/L7: the tempting advice, and why it fails
  const nA = s.win(6, null);
  if (nA > 0) {
    const slide = s.e(7, 0.8, 0.2);
    const x = 960 - 520 * slide, y = 300 - 20 * slide;
    card(ctx, x - 330, y - 90, 660, 180, {alpha: nA * s.e(6, 0.5, 0.3), glow: 'rgba(255,209,102,0.2)'});
    text(ctx, 'Open in a corner?', x, y, {size: 60, font: 'Display Bold', color: C.gold, alpha: nA * s.e(6, 0.5, 0.3)});
    const xA = s.e(7, 0.3, 0.8 * (s.ends[7] - s.cues[7]));
    text(ctx, '✗', x, y, {size: 260, color: C.bad, glow: 30, alpha: nA * xA * 0.85});
    if (slide > 0) bars(ctx, s, nA * slide);
  }
}

const lerpX = (a, b, p) => a + (b - a) * p;

function bars(ctx, s, a) {
  const dur = s.ends[7] - s.cues[7];
  const x0 = 1010, w = 760;
  text(ctx, "share of blue's moves that give up the win", x0, 170, {size: 34, align: 'left', color: C.dim, alpha: a});
  [['2nd move', 'blue2Bad', 0.05], ['3rd move', 'blue3Bad', 0.3]].forEach(([label, key, delay], g) => {
    const y = 280 + g * 330;
    const ga = a * s.e(7, 0.5, delay * dur);
    text(ctx, `blue's ${label}`, x0, y, {size: 40, font: 'Display Bold', align: 'left', alpha: ga});
    [[0, 'corner', C.p1], [4, 'middle', C.violet]].forEach(([o, name, col], k) => {
      const v = BY[o][key];
      const grow = s.e(7, 1.0, delay * dur + 0.3 + k * 0.3);
      const yy = y + 75 + k * 90;
      text(ctx, name, x0, yy, {size: 32, align: 'left', color: C.dim, alpha: ga});
      ctx.save(); ctx.globalAlpha *= ga;
      ctx.fillStyle = col; ctx.shadowColor = col; ctx.shadowBlur = 16;
      ctx.beginPath(); ctx.roundRect(x0 + 150, yy - 22, Math.max(4, w * 0.8 * v * grow), 44, 8); ctx.fill();
      ctx.restore();
      text(ctx, `${pct(v * grow)}%`, x0 + 170 + w * 0.8 * v * grow, yy, {size: 36, font: 'Rounded Bold', align: 'left', alpha: ga});
    });
  });
}

export function sfx(s) {
  const mistakes = [0, 1, 2, 3].map((j) => ({t: s.at(0) + 4.2 + j * 0.3, kind: 'tick', gain: 0.4, pitch: 0.8}));
  return [...mistakes, {t: s.at(5) + 0.75 * (s.ends[5] - s.at(5)), kind: 'chime', gain: 0.7},
    {t: s.at(7) + 0.8 * (s.ends[7] - s.at(7)), kind: 'rumble', gain: 0.5}];
}
