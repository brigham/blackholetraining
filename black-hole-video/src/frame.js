// Render one frame of one scene: shared background + scene foreground with a
// short fade at the scene edges.
import {createCanvas} from '@napi-rs/canvas';
import {W, H, FPS} from './timeline.js';
import {background, clamp, easeOut, smooth} from './gfx.js';
import {SCENE_RENDERERS} from './scenes/index.js';

const FADE = 0.45;

export function makeHelpers(entry, t) {
  const {cues, ends, dur} = entry;
  const p = (i, d = 0.6, delay = 0) => clamp((t - cues[i] - delay) / d);
  return {
    t, dur, cues, ends,
    T: entry.start + t,
    /** raw progress from line i's cue (+delay) over d seconds */
    p,
    /** eased progress */
    e: (i, d = 0.6, delay = 0) => easeOut(p(i, d, delay)),
    /** seconds since line i started */
    since: (i) => t - cues[i],
    /** 1 while between line i's cue and line j's cue (or scene end), with fades */
    win: (i, j, fi = 0.5, fo = 0.5) => {
      const a = i < 0 ? -1 : cues[i];
      const b = j == null || j >= cues.length ? dur + 1 : cues[j];
      return Math.min(smooth(a, a + fi, t), 1 - smooth(b - fo, b, t));
    },
    /** 1 when t in [cue i + a, cue i + b] */
    at: (i) => cues[i],
  };
}

export function createRenderer() {
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  const fg = createCanvas(W, H);
  const fctx = fg.getContext('2d');
  return {
    canvas,
    draw(entry, frame) {
      const t = frame / FPS;
      const s = makeHelpers(entry, t);
      background(ctx, s.T);
      fctx.setTransform(1, 0, 0, 1, 0, 0);
      fctx.clearRect(0, 0, W, H);
      fctx.globalAlpha = 1;
      SCENE_RENDERERS[entry.id].render(fctx, s);
      const a = Math.min(smooth(0, FADE, t), 1 - smooth(entry.dur - FADE, entry.dur, t));
      ctx.save();
      ctx.globalAlpha = a;
      // subtle zoom-in on entry
      const z = 1 + 0.02 * (1 - easeOut(t / 1.2));
      ctx.translate(W / 2, H / 2); ctx.scale(z, z); ctx.translate(-W / 2, -H / 2);
      ctx.drawImage(fg, 0, 0);
      ctx.restore();
      return ctx;
    },
  };
}
