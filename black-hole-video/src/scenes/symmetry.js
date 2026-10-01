import {C, text, clamp, easeOut, easeInOut, lerp, line, chip} from '../gfx.js';
import {FACTS, geom, drawBoard, symMaps, applySym, neighbors, rc, idxOf} from '../board.js';
import {ENTRIES, SYM_SLOT, SLOT_D, notebook, slotPos} from '../notebook.js';

const MAPS = symMaps(6);
const NAMES = ['original', 'turned ⅓', 'turned ⅔', 'flipped', 'flipped', 'flipped'];
// The position this scene solves, and its six versions.
const E = ENTRIES[SYM_SLOT].cells;
const VARIANTS = MAPS.map((m) => applySym(E, m));
// L0: the arriving board that is already in the notebook.
const MATCH = 4;

// Which symmetry map equals a +120° rotation of the drawn board (so the
// animated rotation can land on an upright, correctly-permuted board), and
// which one is the left-right mirror.
const ROT_G = geom(960, 560, 120);
const ROT_CY = ROT_G.pts.reduce((a, p) => a + p[1], 0) / ROT_G.n;
const ROT = MAPS.find((m) => ROT_G.pts.every(([x, y], i) => {
  const a = 2 * Math.PI / 3, dx = x - 960, dy = y - ROT_CY;
  const [tx, ty] = [960 + dx * Math.cos(a) - dy * Math.sin(a), ROT_CY + dx * Math.sin(a) + dy * Math.cos(a)];
  return Math.hypot(ROT_G.pts[m[i]][0] - tx, ROT_G.pts[m[i]][1] - ty) < 1;
}));
const FLIP = MAPS.find((m) => m.every((j, i) => { const [r, c] = rc(i); return j === idxOf(r, r - c); }));
// L1/L2: the disguise D, which a turn then a flip takes back to E.
const D = MAPS.map((m) => applySym(E, m)).find((d) => applySym(applySym(d, ROT), FLIP).every((v, i) => v === E[i]));
// Follow the middle piece's neighbor lines through the moves.
const HL_END = 12;
const HL0 = [...Array(21).keys()].find((i) => FLIP[ROT[i]] === HL_END);

// L4: first-move classes (orbits of single cells).
const ORBITS = [];
for (let i = 0; i < 21; i++) {
  if (!ORBITS.some((o) => o.includes(i))) ORBITS.push([...new Set(MAPS.map((m) => m[i]))].sort((a, b) => a - b));
}
if (ORBITS.length !== FACTS.plyCounts[1]) throw new Error('symmetry: first-move classes disagree with the book');
const ORBIT_COL = ['#4da3ff', '#ff8a3d', '#5ee0a0', '#8b6cff', '#ffd166'];

export function render(ctx, s) {
  const {t} = s;
  const mid = (i, f) => s.at(i) + f * (s.ends[i] - s.at(i));
  const after = (t0, d = 0.5) => easeOut((t - t0) / d);
  chip(ctx, 'SHORTCUT 2 · SAME GAME, DIFFERENT DISGUISE', s.e(0, 0.5));

  // L0-L1: the notebook, a lookup that hits, then a board in disguise
  const nbA = s.win(0, 2, 0.5, 0.6);
  if (nbA > 0) {
    const shown = clamp((t - s.at(0) - 0.8) / 0.35, 0, SYM_SLOT);
    const hitP = after(mid(0, 0.75), 0.4) * (1 - s.e(1, 0.4));
    notebook(ctx, 620, 545, {alpha: nbA, scale: 0.95, t, shown, hl: hitP > 0 ? {[MATCH]: hitP > 0.5 ? C.good : C.gold} : {}});
    const arrive = easeOut((t - mid(0, 0.55)) / 0.9);
    const x = lerp(2200, 1460, arrive);
    const swap = s.e(1, 0.5, 0.2);
    drawBoard(ctx, geom(x, 500, 66), {cells: ENTRIES[MATCH].cells, t, alpha: nbA * (1 - swap)});
    text(ctx, 'already solved ✓', 1460, 860, {size: 44, font: 'Display Bold', color: C.good, alpha: nbA * hitP});
    drawBoard(ctx, geom(1460, 500, 66), {cells: D, t, alpha: nbA * swap});
    text(ctx, '?', 1700, 330, {size: 150, font: 'Display Heavy', color: C.gold, glow: 30, alpha: nbA * s.e(1, 0.6, 0.8)});
    text(ctx, 'not in the notebook… or is it?', 1460, 860, {size: 38, color: C.ink, alpha: nbA * after(mid(1, 0.6), 0.6)});
  }

  // L2: turn, then flip; the neighbor lines ride along
  const tA = s.win(2, 3, 0.6, 0.5);
  if (tA > 0) {
    const grow = s.e(2, 0.6);
    const rp = easeInOut((t - s.at(2) - 0.9) / 1.6);
    const fp = easeInOut((t - s.at(2) - 3.3) / 1.4);
    let cells = D, hl = HL0;
    ctx.save();
    if (rp < 1) {
      ctx.translate(960, ROT_CY); ctx.rotate(rp * (2 * Math.PI / 3)); ctx.translate(-960, -ROT_CY);
    } else {
      cells = applySym(D, ROT); hl = ROT[HL0];
      if (fp >= 1) { cells = E; hl = HL_END; } else if (fp > 0) { ctx.translate(960, 0); ctx.scale(1 - 2 * fp, 1); ctx.translate(-960, 0); }
    }
    const a = tA * grow;
    drawBoard(ctx, ROT_G, {cells, t, alpha: a, ring: {[hl]: C.gold}});
    spokes(ctx, ROT_G, hl, a);
    ctx.restore();
    text(ctx, 'turn', 960, 150, {size: 44, font: 'Display Bold', color: C.gold, alpha: tA * clamp((t - s.at(2) - 0.7) / 0.3) * (1 - clamp((t - s.at(2) - 2.7) / 0.3))});
    text(ctx, 'flip', 960, 150, {size: 44, font: 'Display Bold', color: C.gold, alpha: tA * clamp((t - s.at(2) - 3.1) / 0.3) * (1 - clamp((t - s.at(2) - 5.0) / 0.3))});
    text(ctx, 'pieces move — every cell keeps the same neighbors → same game', 960, 1010,
      {size: 38, alpha: tA * after(Math.max(s.at(2) + 5.0, mid(2, 0.55)), 0.6)});
  }

  // L3: six disguises fold into one notebook entry
  const gA = s.win(3, 4, 0.5, 0.6);
  if (gA > 0) {
    const NB = [1500, 545, 0.62];
    const fold = easeInOut((t - mid(3, 0.5)) / 1.6);
    const written = fold >= 1;
    const [sx, sy] = slotPos(...NB, SYM_SLOT);
    notebook(ctx, NB[0], NB[1], {alpha: gA * s.e(3, 0.6, 0.3), scale: NB[2], t, hide: written ? [] : [SYM_SLOT],
      hl: written ? {[SYM_SLOT]: C.gold} : {}});
    if (!written) {
      VARIANTS.forEach((cells, k) => {
        const appear = s.e(3, 0.5, 0.3 + k * 0.25);
        const gx = 230 + (k % 3) * 340, gy = 360 + Math.floor(k / 3) * 400;
        const x = lerp(gx, sx, fold), y = lerp(gy, sy - 6 * NB[2], fold);
        const G = geom(x, y, lerp(40, SLOT_D * NB[2], fold));
        drawBoard(ctx, G, {cells, t, alpha: gA * appear * (k === 0 ? 1 : clamp(1 - fold * 1.4))});
        text(ctx, NAMES[k], gx, gy + 140, {size: 28, color: C.dim, alpha: gA * appear * (1 - clamp(fold * 3))});
      });
      text(ctx, 'same game, six ways', 560, 175, {size: 44, font: 'Display Bold', color: C.gold, alpha: gA * s.e(3, 0.5, 1.6) * (1 - clamp(fold * 3))});
    }
    text(ctx, 'solve one → all six are solved', 960, 1010, {size: 42, font: 'Display Bold', color: C.gold, alpha: gA * after(mid(3, 0.5) + 1.7)});
  }

  // L4: the 21 starting cells fall into 5 groups
  const fA = s.e(4, 0.6);
  if (fA > 0) {
    const G = geom(960, 520, 118);
    const pick = after(mid(4, 0.7), 0.6);
    const labels = {}, ring = {};
    ORBITS.forEach((o, g) => {
      const a = after(s.at(4) + 1.2 + g * 0.55, 0.4);
      o.forEach((i) => {
        const rep = i === o[0];
        labels[i] = {text: '', bg: ORBIT_COL[g], scale: 0.86, glow: 18, alpha: a * (rep ? 1 : 1 - 0.65 * pick)};
        if (rep && pick > 0) ring[i] = C.ink;
      });
    });
    drawBoard(ctx, G, {cells: [], t, labels, ring, alpha: fA});
    text(ctx, '21 starting cells', 960, 980, {size: 44, font: 'Display Bold', alpha: fA * (1 - pick)});
    text(ctx, `only ${ORBITS.length} really different`, 960, 980, {size: 48, font: 'Display Bold', color: C.gold, alpha: fA * pick});
  }
}

/** Faint lattice plus one cell's neighbor lines (gold), edge to edge. */
function spokes(ctx, G, hl, a) {
  for (let i = 0; i < G.n; i++) {
    for (const j of neighbors(i)) {
      if (j < i) continue;
      const hot = i === hl || j === hl;
      const [x1, y1] = G.pts[i], [x2, y2] = G.pts[j];
      const dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy), k = (G.R * 1.05) / L;
      line(ctx, x1 + dx * k, y1 + dy * k, x2 - dx * k, y2 - dy * k, hot ? C.gold : 'rgba(150,165,230,0.35)', hot ? 7 : 3, a);
    }
  }
}
