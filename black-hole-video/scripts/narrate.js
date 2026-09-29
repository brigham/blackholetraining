// Produce one WAV per script line and record its duration in
// audio/timings.json (which drives all scene timing).
//
// A recorded line in audio/voice/<scene>-<nn>.wav (48 kHz, any channels)
// always wins. Otherwise the line is synthesized with macOS `say` into
// audio/tts/ (scratch narration), cached by text + voice.
//
//   node scripts/narrate.js            # VOICE=Samantha RATE=178 by default
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync} from 'node:fs';
import {SCENES} from '../src/script.js';
import {AUDIO_DIR, lineKey} from '../src/timeline.js';

const VOICE = process.env.VOICE ?? 'Samantha';
const RATE = process.env.RATE ?? '178';
mkdirSync(`${AUDIO_DIR}/tts`, {recursive: true});
mkdirSync(`${AUDIO_DIR}/voice`, {recursive: true});

function duration(file) {
  return Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration',
    '-of', 'csv=p=0', file]).toString().trim());
}

// `say` reads "Plus one" fine, but a few words need help.
function speakable(text) {
  return text
    .replace(/\bCPU\b/g, 'C P U')
    .replace(/alpha-beta/g, 'alpha beta');
}

const timings = {};
for (const scene of SCENES) {
  timings[scene.id] = scene.lines.map(([text], i) => {
    const key = lineKey(scene.id, i);
    const voiced = `${AUDIO_DIR}/voice/${key}.wav`;
    if (existsSync(voiced)) return {file: voiced, dur: duration(voiced), source: 'voice'};
    const out = `${AUDIO_DIR}/tts/${key}.wav`;
    const stamp = `${out}.sha`;
    const hash = createHash('sha256').update(`${VOICE}|${RATE}|${text}`).digest('hex');
    if (!existsSync(out) || !existsSync(stamp) || readFileSync(stamp, 'utf8') !== hash) {
      const aiff = `${AUDIO_DIR}/tts/${key}.aiff`;
      // `say` occasionally stalls on long inputs; retry with a timeout.
      for (let attempt = 1; ; attempt++) {
        try {
          execFileSync('say', ['-v', VOICE, '-r', RATE, '-o', aiff, speakable(text)], {timeout: 90_000});
          break;
        } catch (e) {
          if (attempt >= 3) throw e;
          process.stderr.write(`say stalled on ${key}, retrying\n`);
        }
      }
      execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', aiff, '-ar', '48000', '-ac', '1', out]);
      unlinkSync(aiff);
      writeFileSync(stamp, hash);
      process.stderr.write(`tts ${key}\n`);
    }
    return {file: out, dur: duration(out), source: 'tts'};
  });
}
writeFileSync(`${AUDIO_DIR}/timings.json`, JSON.stringify(timings, null, 1));
const total = Object.values(timings).flat().reduce((a, l) => a + l.dur, 0);
console.log(`narration: ${Object.values(timings).flat().length} lines, ${(total / 60).toFixed(1)} min of speech`);
