// Produce one WAV per script line and record its duration in
// audio/timings.json (which drives all scene timing).
//
// A recorded line in audio/voice/<scene>-<nn>.wav (48 kHz, any channels)
// always wins. Otherwise the line is synthesized with macOS `say` (scratch
// narration) by default, or with Google Cloud TTS Chirp 3 HD when TTS=chirp.
//
// Synthesized takes live in audio/tts/<scene>-<nn>.<hash>.wav, where the hash
// covers engine + voice + rate + text. Takes are never overwritten, so
// switching engines or voices (or reverting a line's text) reuses audio
// instead of paying for it again. --prune deletes takes the current run
// doesn't use.
//
//   node scripts/narrate.js            # VOICE=Samantha RATE=178 by default
//   TTS=chirp node scripts/narrate.js  # CHIRP_VOICE=en-US-Chirp3-HD-Charon, CHIRP_RATE=1.0
//   node scripts/narrate.js --prune    # ...and delete unused takes
//
// Chirp auth: GOOGLE_API_KEY if set, else `gcloud auth print-access-token`
// (billed to GOOGLE_CLOUD_PROJECT, or the gcloud default project).
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync, unlinkSync} from 'node:fs';
import {SCENES} from '../src/script.js';
import {AUDIO_DIR, lineKey} from '../src/timeline.js';

const ENGINE = process.env.TTS ?? 'say';
if (!['say', 'chirp'].includes(ENGINE)) throw new Error(`TTS must be "say" or "chirp", got "${ENGINE}"`);
const VOICE = ENGINE === 'chirp'
  ? process.env.CHIRP_VOICE ?? 'en-US-Chirp3-HD-Charon'
  : process.env.VOICE ?? 'Samantha';
const RATE = ENGINE === 'chirp' ? Number(process.env.CHIRP_RATE ?? '1.0') : process.env.RATE ?? '178';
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

// Synthesize `text` into `raw` (any format ffmpeg reads) with macOS `say`.
function saySynth(key, text, raw) {
  // `say` occasionally stalls on long inputs; retry with a timeout.
  for (let attempt = 1; ; attempt++) {
    try {
      execFileSync('say', ['-v', VOICE, '-r', RATE, '-o', raw, speakable(text)], {timeout: 90_000});
      return;
    } catch (e) {
      if (attempt >= 3) throw e;
      process.stderr.write(`say stalled on ${key}, retrying\n`);
    }
  }
}

let chirpAuth;
function chirpHeaders() {
  if (!chirpAuth) {
    if (process.env.GOOGLE_API_KEY) {
      chirpAuth = {'x-goog-api-key': process.env.GOOGLE_API_KEY};
    } else {
      const gcloud = (...args) => execFileSync('gcloud', args).toString().trim();
      const project = process.env.GOOGLE_CLOUD_PROJECT || gcloud('config', 'get-value', 'project');
      chirpAuth = {Authorization: `Bearer ${gcloud('auth', 'print-access-token')}`};
      if (project) chirpAuth['x-goog-user-project'] = project;
    }
  }
  return chirpAuth;
}

// Synthesize `text` into `raw` (a 48 kHz WAV) with Google Cloud TTS Chirp 3 HD.
async function chirpSynth(key, text, raw) {
  const body = {
    input: {text},
    voice: {languageCode: VOICE.split('-').slice(0, 2).join('-'), name: VOICE},
    audioConfig: {audioEncoding: 'LINEAR16', sampleRateHertz: 48000, speakingRate: RATE},
  };
  for (let attempt = 1; ; attempt++) {
    const res = await fetch('https://texttospeech.googleapis.com/v1/text:synthesize', {
      method: 'POST',
      headers: {'Content-Type': 'application/json', ...chirpHeaders()},
      body: JSON.stringify(body),
    });
    if (res.ok) {
      writeFileSync(raw, Buffer.from((await res.json()).audioContent, 'base64'));
      return;
    }
    const detail = await res.text();
    if (attempt >= 3 || (res.status !== 429 && res.status < 500)) {
      throw new Error(`Chirp TTS failed on ${key}: ${res.status} ${detail}`);
    }
    process.stderr.write(`chirp ${res.status} on ${key}, retrying\n`);
    await new Promise((r) => setTimeout(r, 2000 * attempt));
  }
}

const TTS_DIR = `${AUDIO_DIR}/tts`;
const takePath = (key, hash) => `${TTS_DIR}/${key}.${hash.slice(0, 16)}.wav`;

// One-time migration from the old one-slot cache (<key>.wav + <key>.wav.sha
// holding the full hash): rename each take to its hashed name.
for (const name of readdirSync(TTS_DIR)) {
  const m = name.match(/^(.+)\.wav\.sha$/);
  if (!m) continue;
  const old = `${TTS_DIR}/${m[1]}.wav`;
  if (existsSync(old)) renameSync(old, takePath(m[1], readFileSync(`${TTS_DIR}/${name}`, 'utf8').trim()));
  unlinkSync(`${TTS_DIR}/${name}`);
}

const timings = {};
for (const scene of SCENES) {
  timings[scene.id] = [];
  for (const [i, [text]] of scene.lines.entries()) {
    const key = lineKey(scene.id, i);
    const voiced = `${AUDIO_DIR}/voice/${key}.wav`;
    if (existsSync(voiced)) {
      timings[scene.id].push({file: voiced, dur: duration(voiced), source: 'voice'});
      continue;
    }
    // `say` omits the engine so its hashes match takes made before Chirp existed.
    const id = ENGINE === 'say' ? `${VOICE}|${RATE}` : `${ENGINE}|${VOICE}|${RATE}`;
    const hash = createHash('sha256').update(`${id}|${text}`).digest('hex');
    const out = takePath(key, hash);
    if (!existsSync(out)) {
      const raw = `${TTS_DIR}/${key}.raw.${ENGINE === 'say' ? 'aiff' : 'wav'}`;
      const part = `${TTS_DIR}/${key}.part.wav`;
      if (ENGINE === 'chirp') await chirpSynth(key, text, raw);
      else saySynth(key, text, raw);
      execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', raw, '-ar', '48000', '-ac', '1', part]);
      unlinkSync(raw);
      renameSync(part, out); // only complete takes ever get a hashed name
      process.stderr.write(`tts ${key}\n`);
    }
    timings[scene.id].push({file: out, dur: duration(out), source: 'tts'});
  }
}
writeFileSync(`${AUDIO_DIR}/timings.json`, JSON.stringify(timings, null, 1));

if (process.argv.includes('--prune')) {
  const used = new Set(Object.values(timings).flat().map((l) => l.file));
  const unused = readdirSync(TTS_DIR).map((n) => `${TTS_DIR}/${n}`).filter((f) => !used.has(f));
  for (const f of unused) unlinkSync(f);
  console.log(`pruned ${unused.length} unused takes`);
}
const total = Object.values(timings).flat().reduce((a, l) => a + l.dur, 0);
console.log(`narration: ${Object.values(timings).flat().length} lines, ${(total / 60).toFixed(1)} min of speech`);
