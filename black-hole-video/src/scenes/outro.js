import {C, text, clamp, easeBack, card, blackHole} from '../gfx.js';
import {GAME, geom, drawBoard} from '../board.js';
import {moveTimes, playback} from '../anim.js';

export const SITE = process.env.SITE_URL ?? 'example.invalid/blackhole';

export function render(ctx, s) {
  const {t} = s;
  const A0 = s.win(0, 1, 0.6, 0.6);
  if (A0 > 0) {
    const times = moveTimes(20, s.at(0) + 0.3, s.ends[0] - 0.3);
    const {cells, appear} = playback(GAME.moves, times, t, 6, 0.4);
    drawBoard(ctx, geom(960, 540, 115), {cells, appear, t, alpha: A0});
  }
  const mA = s.win(1, 2);
  if (mA > 0) {
    [['Puzzles', 'endgames, 2–6 moves left'], ['Nightmare', 'opening book + exact solver'], ['Singularity', 'the neural network']].forEach(([n, d], k) => {
      const a = s.e(1, 0.5, 1.5 + k * 2.2) * mA;
      const x = 150 + k * 560, lift = (1 - easeBack(s.p(1, 0.6, 1.5 + k * 2.2))) * 50;
      card(ctx, x, 330 + lift, 500, 280, {alpha: a, glow: k === 1 ? 'rgba(255,84,112,0.3)' : k === 2 ? 'rgba(139,108,255,0.35)' : 'rgba(94,224,160,0.3)'});
      text(ctx, n, x + 250, 430 + lift, {size: 56, font: 'Display Bold', alpha: a});
      text(ctx, d, x + 250, 510 + lift, {size: 28, color: C.dim, alpha: a});
    });
    text(ctx, 'play in your browser', 960, 200, {size: 44, color: C.dim, alpha: mA});
    text(ctx, SITE, 960, 760, {size: 64, font: 'Display Bold', color: C.gold, glow: 20, alpha: mA * s.e(1, 0.5, 0.8)});
  }
  const eA = s.win(2, null, 0.6, 0.1);
  if (eA > 0) {
    blackHole(ctx, 960, 430, 110 * clamp(s.p(2, 2)), t * 0.6, eA);
    text(ctx, 'Go first.', 960, 700, {size: 90, font: 'Display Heavy', alpha: eA * s.e(2, 0.5, 0.2)});
    text(ctx, 'You\'re supposed to win by one.', 960, 800, {size: 50, color: C.gold, alpha: eA * s.e(2, 0.5, 1.8)});
    text(ctx, SITE, 960, 960, {size: 40, color: C.dim, alpha: eA * s.e(2, 0.5, 4)});
  }
}

export function sfx(s) {
  return [{t: s.at(2), kind: 'rumble'}, {t: s.at(2) + 1.8, kind: 'chime'}];
}
