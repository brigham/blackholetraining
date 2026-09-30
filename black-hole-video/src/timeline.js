// Scene timing derived from narration durations (audio/timings.json).
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {SCENES} from './script.js';

export const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
export const AUDIO_DIR = `${ROOT}/audio`;
export const FPS = 30;
export const W = 1920;
export const H = 1080;

const LEAD = 0.7;  // silence before a scene's first line
const GAP = 0.45;  // between lines
const TAIL = 1.1;  // after the last line
// Extra beats: [sceneId, lineIndex] -> seconds of silence *before* that line.
const PAUSE = {
  'cold_open:5': 0.8, 'answer:1': 1.2, 'answer:2': 0.6, 'twist:2': 0.5,
  'no_rule:6': 0.4, 'patterns:7': 0.5, 'rules:6': 0.3,
};
const EXTRA_TAIL = {cold_open: 1.6, rules: 1.2, answer: 0.8, outro: 3.0};

export const lineKey = (sceneId, i) => `${sceneId}-${String(i).padStart(2, '0')}`;

export function loadTimeline() {
  const timings = JSON.parse(readFileSync(`${AUDIO_DIR}/timings.json`, 'utf8'));
  let startF = 0;
  return SCENES.map((scene) => {
    const lines = timings[scene.id];
    if (!lines || lines.length !== scene.lines.length) {
      throw new Error(`timings out of date for ${scene.id}; run npm run narrate`);
    }
    let t = LEAD;
    const cues = [], ends = [];
    lines.forEach((l, i) => {
      t += PAUSE[`${scene.id}:${i}`] ?? 0;
      cues.push(t);
      t += l.dur;
      ends.push(t);
      t += GAP;
    });
    // Snap to whole frames so video segments and the audio mix agree exactly.
    const frames = Math.round((t - GAP + TAIL + (EXTRA_TAIL[scene.id] ?? 0)) * FPS);
    const entry = {...scene, startF, frames, start: startF / FPS, dur: frames / FPS, cues, ends, audio: lines};
    startF += frames;
    return entry;
  });
}
