// Hear finalist voices in the real mix: for each voice, narrate the whole
// script with Chirp 3 HD, build the soundtrack (music + SFX), and cut the same
// scenes out of it into audio/finalists/<Name>.wav. Judge them blind with
// `npm run pick -- audio/finalists`.
//
//   VOICES=Despina,Orus node scripts/finalists.js
//   SCENES=cold_open,twist VOICES=... node scripts/finalists.js
//
// Full narrations are cached like any other (see narrate.js), so a voice costs
// ~$0.42 once and nothing after. audio/timings.json and out/soundtrack.wav are
// restored afterwards, so the current narration is left as it was.
import {execFileSync, spawnSync} from 'node:child_process';
import {copyFileSync, existsSync, mkdirSync, renameSync, unlinkSync} from 'node:fs';
import {AUDIO_DIR, loadTimeline} from '../src/timeline.js';

const DEFAULT_SCENES = [
  'cold_open', // hook and pacing
  'rules', // plain explanation
  'no_rule', // an argument with numbers in it
];
const LANG = process.env.CHIRP_LANG ?? 'en-US';
const FADE = 0.4; // seconds, at each cut
const LUFS = -23; // every clip is matched to this loudness (a louder clip tends to win a blind test)
const OUT_DIR = `${AUDIO_DIR}/finalists`;

if (!process.env.VOICES) throw new Error('set VOICES, e.g. VOICES=Despina,Orus');
const prefix = `${LANG}-Chirp3-HD-`;
const voices = process.env.VOICES.split(',').map((v) => v.trim()).map((v) => (v.startsWith(prefix) ? v : prefix + v));
const scenes = process.env.SCENES ? process.env.SCENES.split(',').map((s) => s.trim()) : DEFAULT_SCENES;

const run = (script, env = {}) => execFileSync('node', [script], {stdio: 'inherit', env: {...process.env, ...env}});
const saved = ['audio/timings.json', 'out/soundtrack.wav', 'out/black-hole.srt'].filter((f) => existsSync(f));
for (const f of saved) copyFileSync(f, `${f}.before-finalists`);

mkdirSync(OUT_DIR, {recursive: true});
try {
  for (const voice of voices) {
    const name = voice.slice(prefix.length);
    console.log(`\n== ${name}`);
    run('scripts/narrate.js', {TTS: 'chirp', CHIRP_VOICE: voice});
    run('scripts/mix.js');
    // Cut the chosen scenes (with short fades, since the music runs under
    // the cuts) and join them.
    const timeline = loadTimeline();
    const cuts = scenes.map((id) => {
      const s = timeline.find((sc) => sc.id === id);
      if (!s) throw new Error(`unknown scene ${id}; ids: ${timeline.map((sc) => sc.id).join(', ')}`);
      return s;
    });
    const filter = cuts.map((s, i) => `[0:a]atrim=${s.start}:${s.start + s.dur},asetpts=PTS-STARTPTS,` +
      `afade=t=in:d=${FADE},afade=t=out:st=${s.dur - FADE}:d=${FADE}[c${i}]`).join(';') +
      `;${cuts.map((_, i) => `[c${i}]`).join('')}concat=n=${cuts.length}:v=0:a=1[out]`;
    const cut = `${OUT_DIR}/.${name}.cut.wav`;
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', 'out/soundtrack.wav', '-filter_complex', filter,
      '-map', '[out]', '-c:a', 'pcm_s16le', cut]);
    // Match loudness with a fixed gain, so the voice/music balance and dynamics are untouched.
    const log = spawnSync('ffmpeg', ['-v', 'info', '-i', cut, '-af', 'ebur128', '-f', 'null', '-'],
      {encoding: 'utf8'}).stderr;
    const measured = Number(log.match(/Integrated loudness:\s+I:\s+(-?[\d.]+) LUFS/)[1]);
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', cut, '-af', `volume=${(LUFS - measured).toFixed(2)}dB`,
      '-c:a', 'pcm_s16le', `${OUT_DIR}/${name}.wav`]);
    unlinkSync(cut);
    const secs = cuts.reduce((t, s) => t + s.dur, 0);
    console.log(`→ audio/finalists/${name}.wav (${(secs / 60).toFixed(1)} min: ${scenes.join(', ')})`);
  }
} finally {
  for (const f of saved) renameSync(`${f}.before-finalists`, f);
}
console.log('\nJudge blind: npm run pick -- audio/finalists');
