// Generate SCRIPT.md (narration + visual notes + timings) from src/script.js.
import {writeFileSync, existsSync} from 'node:fs';
import {SCENES, TITLE} from '../src/script.js';
import {loadTimeline, AUDIO_DIR} from '../src/timeline.js';

const tl = existsSync(`${AUDIO_DIR}/timings.json`) ? loadTimeline() : null;
const mmss = (x) => `${Math.floor(x / 60)}:${String(Math.floor(x % 60)).padStart(2, '0')}`;
const words = SCENES.flatMap((s) => s.lines.map(([t]) => t)).join(' ').split(/\s+/).length;

let md = `# ${TITLE}\n\n`;
md += '> Generated from `src/script.js` by `npm run script` — edit the source, not this file.\n\n';
md += `${words} words`;
if (tl) md += ` · ${mmss(tl.at(-1).start + tl.at(-1).dur)} runtime with the current narration`;
md += '.\n\n';
md += 'Recording your own voice: save each line as `audio/voice/<scene>-<nn>.wav` (the ids below), then\n';
md += '`npm run narrate && npm run render`. Timing re-flows around the new durations automatically.\n\n';
SCENES.forEach((s, si) => {
  const e = tl?.[si];
  md += `## ${si + 1}. ${s.title}${e ? ` — ${mmss(e.start)}` : ''}\n\n`;
  md += '| id | narration | on screen |\n|---|---|---|\n';
  s.lines.forEach(([text, visual], i) => {
    md += `| \`${s.id}-${String(i).padStart(2, '0')}\` | ${text.replace(/\|/g, '\\|')} | *${visual.replace(/\|/g, '\\|')}* |\n`;
  });
  md += '\n';
});
writeFileSync('SCRIPT.md', md);
console.log('wrote SCRIPT.md');
