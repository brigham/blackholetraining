// Google Cloud Text-to-Speech (Chirp 3 HD) over REST, shared by narrate.js
// and voices.js.
//
// Auth: GOOGLE_API_KEY if set, else `gcloud auth print-access-token`
// (billed to GOOGLE_CLOUD_PROJECT, or the gcloud default project).
import {execFileSync} from 'node:child_process';
import {writeFileSync} from 'node:fs';

const API = 'https://texttospeech.googleapis.com/v1';

let auth;
function headers() {
  if (!auth) {
    if (process.env.GOOGLE_API_KEY) {
      auth = {'x-goog-api-key': process.env.GOOGLE_API_KEY};
    } else {
      const gcloud = (...args) => execFileSync('gcloud', args).toString().trim();
      const project = process.env.GOOGLE_CLOUD_PROJECT || gcloud('config', 'get-value', 'project');
      auth = {Authorization: `Bearer ${gcloud('auth', 'print-access-token')}`};
      if (project) auth['x-goog-user-project'] = project;
    }
  }
  return auth;
}

// "en-US-Chirp3-HD-Charon" → "en-US"
const languageOf = (voice) => voice.split('-').slice(0, 2).join('-');

// Synthesize `text` into `raw` (a 48 kHz WAV). `label` names the line in errors.
export async function chirpSynth(text, raw, {voice, rate, label}) {
  const body = {
    input: {text},
    voice: {languageCode: languageOf(voice), name: voice},
    audioConfig: {audioEncoding: 'LINEAR16', sampleRateHertz: 48000, speakingRate: rate},
  };
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`${API}/text:synthesize`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', ...headers()},
      body: JSON.stringify(body),
    });
    if (res.ok) {
      writeFileSync(raw, Buffer.from((await res.json()).audioContent, 'base64'));
      return;
    }
    const detail = await res.text();
    if (attempt >= 3 || (res.status !== 429 && res.status < 500)) {
      throw new Error(`Chirp TTS failed on ${label}: ${res.status} ${detail}`);
    }
    process.stderr.write(`chirp ${res.status} on ${label}, retrying\n`);
    await new Promise((r) => setTimeout(r, 2000 * attempt));
  }
}

// All Chirp 3 HD voice names for a language, e.g. "en-US-Chirp3-HD-Aoede". Free.
export async function chirpVoices(language) {
  const res = await fetch(`${API}/voices?languageCode=${language}`, {headers: headers()});
  if (!res.ok) throw new Error(`Chirp voice list failed: ${res.status} ${await res.text()}`);
  return (await res.json()).voices
    .map((v) => v.name)
    .filter((n) => n.startsWith(`${language}-Chirp3-HD-`))
    .sort();
}
