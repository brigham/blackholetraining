// Render stills for review: node scripts/still.js <scene> [line[:offsetSec] | @seconds] ...
// e.g. node scripts/still.js rules 6:1.5 @3  -> out/stills/rules-...png
import {mkdirSync, writeFileSync} from 'node:fs';
import {loadTimeline, FPS} from '../src/timeline.js';
import {createRenderer} from '../src/frame.js';

const [id, ...specs] = process.argv.slice(2);
const entry = loadTimeline().find((e) => e.id === id);
if (!entry) throw new Error(`no scene ${id}`);
mkdirSync('out/stills', {recursive: true});
const r = createRenderer();
for (const spec of specs.length ? specs : entry.cues.map((_, i) => `${i}:1.5`)) {
  let t;
  if (spec.startsWith('@')) t = Number(spec.slice(1));
  else { const [i, off = '1.5'] = spec.split(':'); t = entry.cues[Number(i)] + Number(off); }
  const f = Math.min(entry.frames - 1, Math.round(t * FPS));
  r.draw(entry, f);
  const file = `out/stills/${id}-${spec.replace(/[:@]/g, '_')}.png`;
  writeFileSync(file, await r.canvas.encode('png'));
  console.log(file, `t=${(f / FPS).toFixed(2)}s of ${entry.dur.toFixed(1)}s`);
}
