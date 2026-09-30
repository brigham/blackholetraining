// Audition Chirp 3 HD voices on a few script lines, without narrating the
// whole video. Writes one clip per voice, audio/samples/<Name>.wav: the sample
// lines in order, with a short pause between them. timings.json and the
// narration takes in audio/tts/ are untouched.
//
//   node scripts/voices.js                          # every en-US Chirp 3 HD voice
//   VOICES=Charon,Kore,Puck node scripts/voices.js  # just these
//   SAMPLE_LINES=cold_open-00,rules-02 node scripts/voices.js
//
// Each line is cached per voice + rate + text, so re-runs only pay for new
// voices or lines. CHIRP_RATE (default 1.0) and CHIRP_LANG (default en-US)
// work as in narrate.js; auth is described in chirp.js.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync} from 'node:fs';
import {SCENES} from '../src/script.js';
import {AUDIO_DIR, lineKey} from '../src/timeline.js';
import {chirpSynth, chirpVoices} from './chirp.js';

const DEFAULT_LINES = [
  'cold_open-01', // hook: short, punchy sentences
  'rules-07', // plain explanation
  'no_rule-05', // numbers and a reveal
];
const LANG = process.env.CHIRP_LANG ?? 'en-US';
const RATE = Number(process.env.CHIRP_RATE ?? '1.0');
const PAUSE = 0.7; // seconds between lines
const USD_PER_CHAR = 30 / 1e6; // Chirp 3 HD list price
const SAMPLES_DIR = `${AUDIO_DIR}/samples`;

const texts = new Map(SCENES.flatMap((s) => s.lines.map(([text], i) => [lineKey(s.id, i), text])));
const lines = process.env.SAMPLE_LINES
  ? process.env.SAMPLE_LINES.split(',').map((l) => l.trim())
  : DEFAULT_LINES;
const unknown = lines.filter((l) => !texts.has(l));
if (unknown.length) throw new Error(`unknown line ids: ${unknown.join(', ')} (ids are in SCRIPT.md)`);

const prefix = `${LANG}-Chirp3-HD-`;
const voices = process.env.VOICES
  ? process.env.VOICES.split(',').map((v) => v.trim()).map((v) => (v.startsWith(prefix) ? v : prefix + v))
  : await chirpVoices(LANG);
const shortName = (voice) => voice.slice(prefix.length);

const takePath = (voice, line) => {
  const hash = createHash('sha256').update(`${RATE}|${texts.get(line)}`).digest('hex');
  return `${SAMPLES_DIR}/${shortName(voice)}/${line}.${hash.slice(0, 16)}.wav`;
};

// Say what this run will cost before spending anything.
const todo = voices.flatMap((v) => lines.filter((l) => !existsSync(takePath(v, l))).map((l) => [v, l]));
const chars = todo.reduce((n, [, l]) => n + texts.get(l).length, 0);
console.log(`${voices.length} voices × ${lines.length} lines; ` +
  `synthesizing ${todo.length} new takes, ${chars} chars ≈ $${(chars * USD_PER_CHAR).toFixed(2)}`);

const silence = `${SAMPLES_DIR}/.pause.wav`;
mkdirSync(SAMPLES_DIR, {recursive: true});
if (!existsSync(silence)) {
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono',
    '-t', String(PAUSE), '-c:a', 'pcm_s16le', silence]);
}

for (const voice of voices) {
  const dir = `${SAMPLES_DIR}/${shortName(voice)}`;
  mkdirSync(dir, {recursive: true});
  for (const line of lines) {
    const out = takePath(voice, line);
    if (existsSync(out)) continue;
    const raw = `${dir}/${line}.raw.wav`;
    const part = `${dir}/${line}.part.wav`;
    await chirpSynth(texts.get(line), raw, {voice, rate: RATE, label: `${shortName(voice)} ${line}`});
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', raw, '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', part]);
    unlinkSync(raw);
    renameSync(part, out);
  }
  // Join this voice's lines (in the requested order) into one clip.
  const list = `${dir}/.concat.txt`;
  const parts = lines.flatMap((l, i) => (i ? [silence, takePath(voice, l)] : [takePath(voice, l)]));
  writeFileSync(list, parts.map((f) => `file '${f}'`).join('\n') + '\n');
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', list,
    '-c', 'copy', `${SAMPLES_DIR}/${shortName(voice)}.wav`]);
  unlinkSync(list);
  process.stderr.write(`${shortName(voice)}\n`);
}
console.log(`clips in ${SAMPLES_DIR}/ — e.g. open ${SAMPLES_DIR}/${shortName(voices[0])}.wav`);
