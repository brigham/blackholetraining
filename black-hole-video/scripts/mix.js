// Build the soundtrack (narration + synthesized SFX + ambient pad) and the
// captions file, both from the same timeline the video uses.
//
//   node scripts/mix.js   → out/soundtrack.wav, out/black-hole.srt
//   OUT=out/orus node scripts/mix.js   → the same files under out/orus/
import {execFileSync} from 'node:child_process';
import {mkdirSync, writeFileSync} from 'node:fs';
import {loadTimeline} from '../src/timeline.js';
import {rng} from '../src/gfx.js';
import {makeHelpers} from '../src/frame.js';
import {SCENE_RENDERERS} from '../src/scenes/index.js';

const SR = 48000;
// --sfx-only: effects alone (no narration, no pad) → out/sfx-only.wav, for checking the mix.
const SFX_ONLY = process.argv.includes('--sfx-only');
const timeline = loadTimeline();
const total = timeline.at(-1).start + timeline.at(-1).dur;
const N = Math.ceil(total * SR);
const L = new Float32Array(N), R = new Float32Array(N);
const OUT = process.env.OUT ?? 'out';
mkdirSync(OUT, {recursive: true});

function decode(file) {
  const buf = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 'f32le', '-ac', '1', '-ar', String(SR), '-'],
    {maxBuffer: 1 << 28});
  return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
}
function add(sig, t0, gainL, gainR = gainL) {
  const o = Math.round(t0 * SR);
  for (let i = 0; i < sig.length && o + i < N; i++) {
    if (o + i < 0) continue;
    L[o + i] += sig[i] * gainL; R[o + i] += sig[i] * gainR;
  }
}

// ---------- narration (and a speech envelope for ducking) ----------
const speech = new Float32Array(Math.ceil(total * 100)); // 10 ms resolution
for (const sc of timeline) {
  sc.audio.forEach((line, i) => {
    const t0 = sc.start + sc.cues[i];
    if (!SFX_ONLY) add(decode(line.file), t0, 0.9);
    for (let k = Math.floor(t0 * 100); k < Math.min(speech.length, (t0 + line.dur) * 100); k++) speech[k] = 1;
  });
}

// ---------- SFX ----------
// Proper PRNG: an LCG computed in doubles loses precision and cycles every few
// hundred samples, which turns "noise" into a harsh buzz.
const noise = (() => { const r = rng(1); return () => r() * 2 - 1; })();

/** Two-pole (biquad) low-pass; cutoff may change per sample. */
function lowpass() {
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  return (x, fc, q = 0.707) => {
    const w = 2 * Math.PI * Math.min(fc, SR * 0.45) / SR, al = Math.sin(w) / (2 * q), c = Math.cos(w);
    const a0 = 1 + al, b0 = (1 - c) / 2 / a0, b1 = (1 - c) / a0, a1 = -2 * c / a0, a2 = (1 - al) / a0;
    const y = b0 * x + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
    return y;
  };
}

function synth(kind, pitch = 1) {
  const dur = {tick: 0.12, lock: 0.6, whoosh: 2.0, rumble: 3.2, boom: 2.8, chime: 1.8}[kind] ?? 0.3;
  const n = Math.round(dur * SR);
  const out = new Float32Array(n);
  const lp = lowpass(), lp2 = lowpass();
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR, p = t / dur;
    let v = 0;
    if (kind === 'tick') {
      v = Math.sin(2 * Math.PI * 880 * pitch * t) * Math.exp(-t * 45) + 0.4 * Math.sin(2 * Math.PI * 1760 * pitch * t) * Math.exp(-t * 70);
    } else if (kind === 'lock') {
      v = (Math.sin(2 * Math.PI * 660 * t) * (t < 0.12 ? 1 : 0) + Math.sin(2 * Math.PI * 990 * t) * (t >= 0.1 ? 1 : 0)) * Math.exp(-t * 7) * 0.6;
    } else if (kind === 'rumble') {
      // deep swell: sub glide 52 → 34 Hz plus dark filtered noise
      ph += 2 * Math.PI * (52 - 18 * p) / SR;
      const env = Math.sin(Math.PI * Math.min(1, p * 1.15)) ** 2;
      v = (Math.sin(ph) * 0.8 + Math.sin(2 * ph) * 0.15 + lp(noise(), 90) * 2.2) * env;
    } else if (kind === 'whoosh') {
      // "suck in": noise through a low-pass that closes from ~900 Hz to ~120 Hz
      const fc = 900 * Math.exp(-p * 2) + 120;
      const env = Math.sin(Math.PI * p) ** 2;
      v = lp2(lp(noise(), fc), fc) * env * 3;
    } else if (kind === 'boom') {
      ph += 2 * Math.PI * (58 * Math.exp(-t * 1.2) + 30) / SR;
      v = Math.sin(ph) * Math.exp(-t * 1.3) + lp(noise(), 160) * Math.exp(-t * 4) * 1.5;
    } else if (kind === 'chime') {
      for (const [f, a] of [[523.25, 1], [784, 0.5], [1046.5, 0.35], [1318.5, 0.2]]) v += a * Math.sin(2 * Math.PI * f * t) * Math.exp(-t * (2.5 + f / 800));
      v *= 0.5;
    }
    // soft attack and a short fade at the tail so nothing clicks
    out[i] = v * Math.min(1, t * 200) * Math.min(1, (dur - t) * 20);
  }
  return out;
}
const SFX_GAIN = {tick: 0.12, lock: 0.25, whoosh: 0.18, rumble: 0.22, boom: 0.3, chime: 0.2};
for (const sc of timeline) {
  const mod = SCENE_RENDERERS[sc.id];
  if (!mod.sfx) continue;
  for (const e of mod.sfx(makeHelpers(sc, 0))) {
    const g = (SFX_GAIN[e.kind] ?? 0.2) * (e.gain ?? 1);
    add(synth(e.kind, e.pitch ?? 1), sc.start + e.t, g * 0.9, g * 1.1);
  }
}

// ---------- ambient pad: slow detuned chords, ducked under speech ----------
// One chord per scene, cycling a dark progression (A minor-ish).
const CHORDS = [
  [110, 164.81, 220, 261.63], [98, 146.83, 196, 233.08], [87.31, 130.81, 174.61, 220],
  [82.41, 123.47, 164.81, 207.65], [110, 164.81, 220, 246.94],
];
const XF = 3; // chord crossfade seconds
let duck = 1;
for (let i = 0; i < N; i++) {
  const t = i / SR;
  const si = timeline.findLastIndex((s) => s.start <= t);
  const chordNow = CHORDS[si % CHORDS.length], chordPrev = CHORDS[(si + CHORDS.length - 1) % CHORDS.length];
  const x = Math.min(1, (t - timeline[si].start) / XF);
  const target = speech[Math.floor(t * 100)] ? 0.55 : 1;
  duck += (target - duck) * 0.00008;
  let l = 0, r = 0;
  for (const [chord, w] of [[chordNow, x], [chordPrev, 1 - x]]) {
    if (w <= 0) continue;
    chord.forEach((f, k) => {
      const lfo = 0.6 + 0.4 * Math.sin(2 * Math.PI * (0.05 + k * 0.013) * t + k);
      l += w * lfo * Math.sin(2 * Math.PI * f * 0.998 * t + k);
      r += w * lfo * Math.sin(2 * Math.PI * f * 1.002 * t + 2 * k);
    });
  }
  const fade = Math.min(1, t / 4, (total - t) / 4);
  const g = SFX_ONLY ? 0 : 0.018 * duck * fade;
  L[i] += l * g; R[i] += r * g;
}

// ---------- master: soft limit, write 16-bit stereo WAV ----------
const pcm = Buffer.alloc(N * 4);
for (let i = 0; i < N; i++) {
  pcm.writeInt16LE(Math.round(Math.tanh(L[i] * 1.1) * 32000), i * 4);
  pcm.writeInt16LE(Math.round(Math.tanh(R[i] * 1.1) * 32000), i * 4 + 2);
}
const hdr = Buffer.alloc(44);
hdr.write('RIFF', 0); hdr.writeUInt32LE(36 + pcm.length, 4); hdr.write('WAVE', 8);
hdr.write('fmt ', 12); hdr.writeUInt32LE(16, 16); hdr.writeUInt16LE(1, 20); hdr.writeUInt16LE(2, 22);
hdr.writeUInt32LE(SR, 24); hdr.writeUInt32LE(SR * 4, 28); hdr.writeUInt16LE(4, 32); hdr.writeUInt16LE(16, 34);
hdr.write('data', 36); hdr.writeUInt32LE(pcm.length, 40);
writeFileSync(`${OUT}/${SFX_ONLY ? 'sfx-only' : 'soundtrack'}.wav`, Buffer.concat([hdr, pcm]));
if (SFX_ONLY) process.exit(0);

// ---------- captions ----------
const ts = (x) => {
  const ms = Math.round(x * 1000);
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
};
const cues = [];
for (const sc of timeline) {
  sc.lines.forEach(([txt], i) => {
    // split into caption-sized chunks at sentence/clause boundaries, timed by length
    const words = txt.split(' ');
    const chunks = [];
    let cur = '';
    for (const w of words) {
      if (cur && (cur + ' ' + w).length > 80) { chunks.push(cur); cur = w; } else cur = cur ? `${cur} ${w}` : w;
      if (/[.?!]$/.test(w) && cur.length > 30) { chunks.push(cur); cur = ''; }
    }
    if (cur) chunks.push(cur);
    const t0 = sc.start + sc.cues[i], dur = sc.audio[i].dur;
    const totalLen = chunks.reduce((a, c) => a + c.length, 0);
    let t = t0;
    for (const c of chunks) {
      const d = (dur * c.length) / totalLen;
      cues.push([t, t + d, c]);
      t += d;
    }
  });
}
writeFileSync(`${OUT}/black-hole.srt`, cues.map(([a, b, c], i) => `${i + 1}\n${ts(a)} --> ${ts(b)}\n${c}\n`).join('\n'));
console.log(`soundtrack ${(total / 60).toFixed(2)} min, ${cues.length} captions`);
