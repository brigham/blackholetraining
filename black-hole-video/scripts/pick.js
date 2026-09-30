// Blind voice picker for the clips `npm run voices` wrote to audio/samples/.
// Serves a local page that plays the clips in random order under neutral
// codes; you keep or cut each one, round after round, and only the final
// reveal shows which voice is which.
//
//   node scripts/pick.js                    # then open http://localhost:5199
//   node scripts/pick.js audio/finalists    # any directory of <Name>.wav clips
//
// Codes are stable (derived from a random salt in <dir>/.blind-salt), so
// progress survives restarts. Delete that file to re-blind with new codes.
import {spawnSync} from 'node:child_process';
import {createHmac, randomBytes} from 'node:crypto';
import {createReadStream, existsSync, readdirSync, readFileSync, statSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {AUDIO_DIR} from '../src/timeline.js';

const SAMPLES_DIR = process.argv[2]?.replace(/\/$/, '') ?? `${AUDIO_DIR}/samples`;
const PORT = Number(process.env.PORT ?? 5199);
const PAGE = new URL('./pick.html', import.meta.url);

const names = readdirSync(SAMPLES_DIR).filter((f) => f.endsWith('.wav') && !f.startsWith('.')).map((f) => f.slice(0, -4));
if (!names.length) throw new Error(`no clips in ${SAMPLES_DIR}; run npm run voices (or finalists) first`);

const saltFile = `${SAMPLES_DIR}/.blind-salt`;
if (!existsSync(saltFile)) writeFileSync(saltFile, randomBytes(16).toString('hex'));
const salt = readFileSync(saltFile, 'utf8').trim();

// Neutral 3-character codes, no look-alike characters. Lengthen on collision.
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
function codes(len) {
  return names.map((n) => [...createHmac('sha256', salt).update(n).digest()]
    .slice(0, len).map((b) => ALPHABET[b % ALPHABET.length]).join(''));
}
let len = 3;
while (new Set(codes(len)).size < names.length) len++;
const byCode = new Map(codes(len).map((c, i) => [c, names[i]]));

// Where the first sample line ends, for "first line only" playback in quick
// rounds: voices.js joins lines with 0.7 s of digital silence, which natural
// pauses in speech never reach.
function firstLineEnd(file) {
  const log = spawnSync('ffmpeg', ['-v', 'info', '-i', file, '-af', 'silencedetect=n=-90dB:d=0.6',
    '-f', 'null', '-'], {encoding: 'utf8'}).stderr;
  const m = log.match(/silence_start: ([\d.]+)/);
  return m && Number(m[1]) > 1 ? Number(m[1]) : null;
}
process.stderr.write(`measuring ${names.length} clips… `);
const clips = [...byCode].sort(([a], [b]) => a.localeCompare(b)).map(([code, name]) => ({code, firstLine: firstLineEnd(`${SAMPLES_DIR}/${name}.wav`)}));
process.stderr.write('done\n');

function sendClip(req, res, name) {
  const file = `${SAMPLES_DIR}/${name}.wav`;
  const size = statSync(file).size;
  // Safari won't play <audio> without range support.
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range ?? '');
  if (m) {
    const start = m[1] ? Number(m[1]) : size - Number(m[2]);
    const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    res.writeHead(206, {'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes',
      'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1});
    createReadStream(file, {start, end}).pipe(res);
  } else {
    res.writeHead(200, {'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes', 'Content-Length': size});
    createReadStream(file).pipe(res);
  }
}

createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const json = (body) => {
    res.writeHead(200, {'Content-Type': 'application/json'});
    res.end(JSON.stringify(body));
  };
  if (url.pathname === '/') {
    res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
    res.end(readFileSync(PAGE));
  } else if (url.pathname === '/api/clips') {
    json({salt: salt.slice(0, 8), clips});
  } else if (url.pathname.startsWith('/clip/') && byCode.has(url.pathname.slice(6))) {
    sendClip(req, res, byCode.get(url.pathname.slice(6)));
  } else if (url.pathname === '/api/reveal') {
    // Only for the codes asked about, and only when the page asks.
    const asked = (url.searchParams.get('codes') ?? '').split(',').filter((c) => byCode.has(c));
    json(Object.fromEntries(asked.map((c) => [c, `en-US-Chirp3-HD-${byCode.get(c)}`])));
  } else {
    res.writeHead(404).end();
  }
}).listen(PORT, '127.0.0.1', () => console.log(`voice picker: http://localhost:${PORT}`));
