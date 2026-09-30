// Render the video: each scene to its own H.264 segment (in parallel), then
// concatenate and mux with the soundtrack.
//
//   node scripts/render.js                 # everything → out/black-hole.mp4
//   node scripts/render.js rules answer    # just re-render those segments, then re-assemble
//   node scripts/render.js --audio-only    # soundtrack changed: re-mix and re-mux only
//   JOBS=4 CRF=20 node scripts/render.js
//   OUT=out/orus node scripts/render.js    # a separate version, e.g. per voice
//
// Each segment records the timing it was rendered for (<scene>.stamp). A
// segment whose timing no longer matches (the narration changed, e.g. a new
// voice) is always re-rendered, so partial and --audio-only runs can't pair
// new audio with out-of-sync video. Changes to scene code are not detected:
// name those scenes, or re-render everything.
import {spawn, execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync, readFileSync, writeFileSync, existsSync} from 'node:fs';
import {cpus} from 'node:os';
import {fileURLToPath} from 'node:url';
import {loadTimeline, W, H, FPS} from '../src/timeline.js';

const SELF = fileURLToPath(import.meta.url);
const OUT = process.env.OUT ?? 'out';
const SEG = `${OUT}/segments`;
const CRF = process.env.CRF ?? '17';

// Everything a segment's pixels depend on, apart from scene code.
const stampOf = ({audio, ...entry}) => createHash('sha256').update(JSON.stringify(entry)).digest('hex');
const isFresh = (e) => existsSync(`${SEG}/${e.id}.mp4`) && existsSync(`${SEG}/${e.id}.stamp`)
  && readFileSync(`${SEG}/${e.id}.stamp`, 'utf8') === stampOf(e);

async function worker(id) {
  const {createRenderer} = await import('../src/frame.js');
  const entry = loadTimeline().find((e) => e.id === id);
  const ff = spawn('ffmpeg', ['-y', '-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${W}x${H}`,
    '-r', String(FPS), '-i', '-', '-c:v', 'libx264', '-preset', 'medium', '-crf', CRF, '-pix_fmt', 'yuv420p',
    '-r', String(FPS), `${SEG}/${id}.mp4`], {stdio: ['pipe', 'inherit', 'inherit']});
  const r = createRenderer();
  for (let f = 0; f < entry.frames; f++) {
    const ctx = r.draw(entry, f);
    const px = ctx.getImageData(0, 0, W, H).data;
    if (!ff.stdin.write(Buffer.from(px.buffer, px.byteOffset, px.byteLength))) {
      await new Promise((res) => ff.stdin.once('drain', res));
    }
  }
  ff.stdin.end();
  await new Promise((res, rej) => ff.on('close', (c) => (c === 0 ? res() : rej(new Error(`ffmpeg ${c}`)))));
  writeFileSync(`${SEG}/${id}.stamp`, stampOf(entry));
}

async function main() {
  if (process.argv[2] === '--worker') return worker(process.argv[3]);
  mkdirSync(SEG, {recursive: true});
  const timeline = loadTimeline();
  // --audio-only: keep existing video segments, just rebuild the soundtrack and re-mux.
  const audioOnly = process.argv.includes('--audio-only');
  const want = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const stale = timeline.filter((e) => !isFresh(e));
  const todo = audioOnly ? stale : timeline.filter((e) => !want.length || want.includes(e.id) || stale.includes(e));
  todo.sort((a, b) => b.frames - a.frames); // longest first
  const extra = todo.filter((e) => want.length ? !want.includes(e.id) : audioOnly).map((e) => e.id);
  if (extra.length) console.log(`also re-rendering, timing changed: ${extra.join(', ')}`);
  const jobs = Number(process.env.JOBS ?? Math.max(1, Math.floor(cpus().length * 0.7)));
  const t0 = Date.now();
  const queue = [...todo];
  await Promise.all(Array.from({length: jobs}, async () => {
    for (let e; (e = queue.shift());) {
      const s = Date.now();
      await new Promise((res, rej) => spawn(process.execPath, [SELF, '--worker', e.id], {stdio: 'inherit'})
        .on('close', (c) => (c === 0 ? res() : rej(new Error(`scene ${e.id} failed`)))));
      console.log(`✓ ${e.id} (${e.frames} frames, ${((Date.now() - s) / 1000).toFixed(0)}s)`);
    }
  }));
  console.log(`rendered ${todo.length} scenes in ${((Date.now() - t0) / 1000).toFixed(0)}s`);

  const missing = timeline.filter((e) => !isFresh(e));
  if (missing.length) { console.log(`not assembling; missing or stale: ${missing.map((e) => e.id).join(', ')}`); return; }
  execFileSync(process.execPath, ['scripts/mix.js'], {stdio: 'inherit', env: {...process.env, OUT}});
  writeFileSync(`${SEG}/list.txt`, timeline.map((e) => `file '${e.id}.mp4'`).join('\n'));
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', `${SEG}/list.txt`,
    '-i', `${OUT}/soundtrack.wav`, '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k',
    '-movflags', '+faststart', `${OUT}/black-hole.mp4`], {stdio: 'inherit'});
  console.log(`→ ${OUT}/black-hole.mp4, ${OUT}/black-hole.srt`);
}
main().catch((e) => { console.error(e); process.exit(1); });
