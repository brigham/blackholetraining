# black-hole-video

An ~15-minute explainer for a general audience: the rules of Black Hole, how we
solved it, the "+1 from every opening" result, the tempting patterns in the
solver's hints that never add up to a rule, why perfect play won't compress
into one (though a few rules play well), the neural opponent, and the audit that deleted our own "ceiling."

- **Script:** [`SCRIPT.md`](SCRIPT.md), generated from [`src/script.js`](src/script.js)
  (the single source for narration, captions and timing).
- **Output:** `out/black-hole.mp4` (1080p30, H.264/AAC) and `out/black-hole.srt`
  (upload the captions to YouTube separately; they're not burned in).

## How it works

No video framework: each frame is drawn with Canvas 2D
([`@napi-rs/canvas`](https://github.com/Brooooooklyn/canvas), prebuilt binaries,
no install scripts) and piped as raw RGBA into ffmpeg. Scenes render in
parallel to `out/segments/<scene>.mp4`, then get concatenated and muxed with a
synthesized soundtrack.

```
src/script.js        narration lines + visual notes, per scene
src/timeline.js      scene timing, derived from narration durations
src/gfx.js           palette, easing, starfield, black hole, text/cards/bars
src/board.js         board geometry + drawing; rules from ../black-hole-board
src/anim.js          game playback, swallowing, flights
src/scenes/*.js      one module per scene: render(ctx, s) and optional sfx(s)
scripts/extract_data.py   real numbers/positions → data/facts.json
scripts/narrate.js   per-line narration WAVs → audio/timings.json
scripts/mix.js       narration + SFX + ambient pad → out/soundtrack.wav, captions
scripts/render.js    frames → segments → out/black-hole.mp4
scripts/still.js     PNG stills for review
```

Scenes get `s.p(i, dur, delay)` / `s.e(...)` (progress and eased progress from
the start of narration line *i*) and `s.win(i, j)` (a fade window from line *i*
to line *j*), so animation stays synced to the voice even when the audio changes.

## Every number is real

`data/facts.json` is extracted from the shared opening book
(`../opening-book/book_v3.jsonl`, plies 0–5 merged), the 5-row book, and
`black-hole-go/bin/evaluate_position` for the rest of the perfectly played game.
The game on screen is a genuine perfect game (value +1 at every ply; ties broken
by a seeded RNG). Scoring and "locked-in" checks use the board package's model,
not a new copy of the rules. `npm test` pins every on-screen claim to the data.
The other figures (16,000 CPU-hours, 73% → 96.2%, 84 → 89%, pairing/decision-tree
results) come from `docs/` and `black-hole-go/NEURAL_MCTS.md`; each scene in
`src/script.js` names its sources.

## Commands

```sh
npm ci
npm run data                 # re-extract facts (needs opening-book/ + black-hole-go/bin)
npm run narrate              # TTS any changed/missing lines (macOS `say`)
TTS=chirp npm run narrate    # …or with Google Cloud TTS Chirp 3 HD (see below)
npm run voices               # audition Chirp voices on a few lines
node scripts/still.js answer 4:3 @12   # stills: line 4 + 3 s, and t = 12 s
npm run render               # everything → out/black-hole.mp4
npm run render -- rules      # re-render one scene, then re-assemble
OUT=out/orus npm run render   # a separate version (own segments, soundtrack, mp4)
npm test
```

`JOBS` (parallel scenes, default 70% of cores) and `CRF` (default 17) tune the render.
Each segment remembers the timing it was rendered for, and any segment whose
timing changed (edited or re-voiced narration) is re-rendered even on a partial
or `--audio-only` run. Changes to scene *code* aren't detected, so name those
scenes or re-render everything.
`SITE_URL` sets the URL on the outro cards (default `example.invalid/blackhole`).

## Replacing the scratch voice

The narration is macOS `say -v Samantha`: fine for timing, not for publishing.
To use a real voice, record each line as `audio/voice/<id>.wav` (ids are in
`SCRIPT.md`, e.g. `rules-03.wav`), then `npm run narrate && npm run render`.
Recorded lines win over TTS line by line, so you can swap them in gradually.

For a better synthetic voice, `TTS=chirp npm run narrate` uses Google Cloud
Text-to-Speech [Chirp 3 HD](https://cloud.google.com/text-to-speech/docs/chirp3-hd)
(about $0.42 for the whole ~14k-character script, and within the monthly free tier
if one applies). Enable the Text-to-Speech API on a project, then authenticate with either
`GOOGLE_API_KEY=…` or `gcloud auth login` (billed to `GOOGLE_CLOUD_PROJECT`, else
the gcloud default project). `CHIRP_VOICE` picks the voice (default
`en-US-Chirp3-HD-Charon`) and `CHIRP_RATE` the speaking rate (default `1.0`).
Every take is kept in `audio/tts/`, named by a hash of engine + voice + rate +
text, so only new text or settings are billed: switching engines or voices back
and forth, or reverting a line, reuses takes you already have.
`npm run narrate -- --prune` deletes takes the current run doesn't use (it
keeps only the current engine's, so prune with care). Run it on the host:
the dev sandbox has no Google credentials.

To pick a voice without narrating the whole video, `npm run voices` reads three
sample lines in every `en-US` Chirp 3 HD voice (about 30; roughly $0.30 for all)
and writes one clip per voice to `audio/samples/<Name>.wav`. Narrow it with
`VOICES=Charon,Kore,Puck`, or choose lines with `SAMPLE_LINES=cold_open-00,rules-02`
(ids from `SCRIPT.md`). It prints the cost before synthesizing, caches every take,
and doesn't touch `timings.json`. To choose without being swayed by the names, `npm run pick` serves a blind
picker at http://localhost:5199: clips play in random order under neutral codes,
you keep or cut each one (first line only in round 1), survivors are reshuffled
into the next round, and names are revealed only when you ask. Progress
survives reloads.

For the last few, hear them in the real mix: `VOICES=Despina,Orus npm run
finalists` narrates the whole script in each voice (~$0.42 per voice, once),
builds the soundtrack, and cuts the same scenes (`SCENES=`, default cold open,
rules and no-rule) into loudness-matched clips in `audio/finalists/`. Your
current `timings.json` and soundtrack are restored afterwards. Judge them with
`npm run pick -- audio/finalists`. Then narrate with the winner:
`TTS=chirp CHIRP_VOICE=en-US-Chirp3-HD-<Name> npm run narrate`.
