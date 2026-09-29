import {C, text, clamp, easeOut, easeBack, rng, blackHole} from '../gfx.js';
import {GAME, geom, drawBoard} from '../board.js';
import {moveTimes, playback, swallow} from '../anim.js';

const G = geom(960, 540, 112);

export function render(ctx, s) {
  const {t} = s;
  const tEnd = s.ends[1] - 0.2;
  const times = moveTimes(20, s.at(1) + 0.2, tEnd);
  const {cells, appear} = playback(GAME.moves, times, t, 6, 0.25);
  const swallowP = clamp((t - s.at(2) - 1.0) / 1.8);
  const holeS = clamp((t - s.at(2)) / 1.0);
  const boardFade = 1 - 0.75 * s.e(3, 1.0);
  const boardOut = 1 - s.e(5, 0.8);

  drawBoard(ctx, G, {
    cells, appear, t, alpha: s.e(0, 2.5) * boardFade * boardOut,
    hole: {idx: GAME.hole, s: holeS},
    override: swallow(G, cells, GAME.hole, swallowP),
  });

  // +1
  const a3 = s.win(3, 5, 0.3, 0.6);
  if (a3 > 0) {
    const pop = easeBack(s.p(3, 0.5));
    let alpha = a3;
    if (t > s.at(4)) {
      // flicker
      const f = Math.sin((t - s.at(4)) * 23) * Math.sin((t - s.at(4)) * 7.1);
      alpha *= f > 0.6 ? 0.35 : 1;
    }
    ctx.save();
    ctx.translate(960, 470); ctx.scale(pop, pop);
    text(ctx, '+1', 0, 0, {size: 330, font: 'Display Heavy', color: C.gold, glow: 60, alpha});
    ctx.restore();
    text(ctx, 'FIRST PLAYER WINS · FROM EVERY OPENING', 960, 720, {size: 34, spacing: 6, color: C.ink, alpha: alpha * s.e(3, 0.6, 1.2)});
  }
  // drifting question marks
  const a4 = s.win(4, 5, 0.6, 0.6);
  if (a4 > 0) {
    const r = rng(3);
    for (let i = 0; i < 26; i++) {
      const x = r() * 1920, y0 = r() * 1080, sp = 12 + r() * 30, sz = 30 + r() * 70;
      const y = (y0 - (t - s.at(4)) * sp + 1080) % 1080;
      text(ctx, '?', x, y, {size: sz, font: 'Display Light', color: C.dim, alpha: a4 * (0.15 + r() * 0.35)});
    }
  }
  // title
  const a5 = s.win(5, null, 0.9, 0.5);
  if (a5 > 0) {
    const hx = 960, hy = 520;
    const grow = easeOut(s.p(5, 1.6));
    // black hole behind the title
    titleHole(ctx, hx, hy - 10, 120 * grow, t, a5);
    text(ctx, 'BLACK HOLE', hx, hy, {size: 180, font: 'Display Heavy', spacing: 26 * grow + 4, color: C.ink, glow: 30, glowColor: '#ffb46b', alpha: a5});
    text(ctx, 'a tiny game with an unexplained answer', hx, hy + 200, {size: 40, font: 'Display Light', color: C.dim, alpha: a5 * s.e(5, 0.8, 0.9), spacing: 2});
  }
}

function titleHole(ctx, x, y, r, t, a) {
  ctx.save(); ctx.globalAlpha *= a * 0.9;
  blackHole(ctx, x, y, r, t * 0.6, 1);
  ctx.restore();
}

export function sfx(s) {
  const times = moveTimes(20, s.at(1) + 0.2, s.ends[1] - 0.2);
  return [
    ...times.map((t, k) => ({t, kind: 'tick', gain: 0.5, pitch: k % 2 ? 0.8 : 1})),
    {t: s.at(2), kind: 'rumble'},
    {t: s.at(2) + 1.0, kind: 'whoosh'},
    {t: s.at(3), kind: 'boom'},
    {t: s.at(5), kind: 'rumble', gain: 0.8},
  ];
}
