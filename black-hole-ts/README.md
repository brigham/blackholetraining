# Black Hole

React/Vite frontend for playing Black Hole against trained models, the 5-row
perfect solver, and the partial 6-row opening book.

## Local Development

Install dependencies and start Vite:

```sh
npm install
npm run dev
```

The dev server loads static runtime artifacts from `public/`, including the
solver WASM files and opening-book data.

## Build The Site

Build the production site into `dist/`:

```sh
npm run build
```

**Telemetry is inactive for now.** Nothing in the app calls `src/telemetry.ts`
(the only caller went away in the site redesign, ba9216f), so the module isn't
in the build and `VITE_TELEMETRY_URL` has no effect. The record shape, including
the `assists` field, is kept for when it's wired back up. When it was active,
you pointed submissions at the Cloud Run telemetry service by setting
`VITE_TELEMETRY_URL` while building:

```sh
VITE_TELEMETRY_URL=https://black-hole-telemetry-...run.app/losses npm run build
```

### Feature flags

Features that aren't ready for the public site stay in the code but are left
out of production builds. They are on under `npm run dev` and off under
`npm run build`; set `VITE_FEATURE_<NAME>=true` or `false` to override either.
See `src/features.ts`.

| Flag | Feature |
|------|---------|
| `PUZZLES` | Endgame puzzles (`#/puzzles`, shared puzzle links, nav and home card) |
| `COACH` | Experimental coach diagnosis in game review |
| `STEP_COST_OVERLAY` | "Step cost" board numbers mode |
| `CLASSIC` | Classic (phaseBot) opponent card in Explore |
| `SINGULARITY` | Singularity challenge card and watch-picker option |
| `RULE_TIP` | Generic rule tip as the first hint step |
| `LEGACY_MODELS` | Original PPO/ONNX model opponents and onnxruntime-web (gated in `ModelLoader.tsx`) |

```sh
VITE_FEATURE_PUZZLES=true npm run build
```

## Solver Artifacts

The app loads Go solver binaries from `public/`:

- `public/solver.wasm` - 5-row solver with the small-game build tag.
- `public/solver6.wasm` - 6-row solver.
- `public/wasm_exec.js` - Go WASM runtime glue.
- `public/smallgame_book.jsonl` - 5-row opening book.

Rebuild the WASM artifacts from the sibling Go repo:

```sh
npm run build:solver
```

By default the script expects the Go repo at `../black-hole-go`. Override that
with `GO_REPO` if needed:

```sh
GO_REPO=/path/to/black-hole-go npm run build:solver
```

To also regenerate the 5-row opening book:

```sh
npm run build:solver -- --book
```

## 6-Row Opening Book

The 6-row book is served in a compact binary format (v3). Its sources live in
the shared `opening-book/` directory at the repository root: `book_v3.jsonl`
(plies 0–4) plus the solve_v4 task results for each deeper ply (`results/` for
ply 5, `results_ply6/` for ply 6). Refresh them from GCS with:

```sh
GCS_BUCKET=your-bucket npm run book:download
```

Then build the web book:

```sh
npm run book:build
```

This runs `black-hole-go/cmd/build_book_v3`, which checks every entry, verifies
the result against the JSON book in all six orientations, and writes:

- `public/books/solver6/v3/manifest.json`
- `public/books/solver6/v3/p<ply>/<shard>.bin`

Each ply is one layer, split into shards of about 22 KB by the low bits of the
canonical hash; a record is a 6-byte key plus one 4-bit score per empty cell
(see `black-hole-go/pkg/blackhole/book_v3.go`). The manifest's `minPly`,
`maxPly` and `completeMaxPly` set where the app uses the book: book opponents
play from it through `completeMaxPly` and solve live after that, and hints use
it through `maxPly`. Its `buildId` is added to shard URLs so the service worker
never mixes shards from different builds. The builder refuses to replace a
larger book unless passed `-allow-shrink`; `go run ./cmd/build_book_v3
-dump=<cells>` prints one position as JSON.

## Endgame Puzzles

The homepage offers **Play now**, **Continue game** when a game is saved, and
**Learn by playing**. Play now starts a standard game against Easy immediately.
The interactive lesson starts at the final move, lets players compare the two
possible endings, then introduces a full game. **New game options** includes
Easy/Medium/Hard and local two-player play. **Explore** includes Nightmare,
Singularity, the small board, Classic, and AI-versus-AI play.

Player one is blue and player two is orange, matching the video. Practice games
provide undo and progressive hints. The first hint offers a rule-based idea to
consider; the next highlights a best move once every legal move has an exact
score; the last reveals all outcomes and margins. Hints reset when the board
changes, including after undo or an opponent move. Incomplete searches never
claim a best move. Opening-book hints cover the opening, with live exact search
continuing from five moves played (up to sixteen empty cells on the standard
board). Live results fill in progressively; midgame searches can take longer.
A move's hints always refer to the side to move.
Board overlay selections persist across moves and undo. Selecting final margins
requests fresh exact scores on each human turn, independently of the hint panel.
Midgame scores are labeled **Safe points**. Newly safe pieces briefly gain a
ring. The ending stages the black hole, swallowed neighbors, and counting of
points kept, followed by the result and losses. Reduced-motion preferences show
the final counts immediately and suppress animated effects. Sound is optional
and off by default.

The app uses hash routes so links, refresh, and browser history work on static
hosting. An unfinished game is retained while visiting puzzles, the lesson, and
replays. The lesson and sound preferences are saved locally.

Choose **Puzzles** in the navigation. Ten levels on the standard
6-row board progress from two to six placements remaining (both players' moves
combined). Every position is generated from a legal move sequence and verified
by the existing exact Go/WASM evaluator. Levels alternate between multiple
winning opening choices and a single winning opening choice; this does not
claim a unique winning strategy throughout the entire puzzle.

Any win solves the puzzle. Three stars require the original position's best
possible winning margin; two require at least half that margin (rounded up);
one rewards any smaller win. Draws and losses earn no stars. The target stays
fixed throughout the attempt, including after undo. Hints and undo are labeled
as help but do not reduce stars. Best star ratings are saved per level and can
only improve on replay, including alternate positions. Existing completion
records are preserved without inventing a star rating for old attempts.

The opponent maximizes its exact final
score without time cutoffs. Players can play mistakes through, undo, retry,
reveal W/D/L hints, or request another position. Completed levels are saved in
local storage; the current attempt is not restored after a reload. Puzzle play
does not submit game telemetry.

Tune depth and winning-choice counts in `src/puzzles.ts`. Default positions use
stable seeds so a numbered puzzle is reproducible. Run the puzzle verification
with Node 22.18+ (native TypeScript support):

```sh
node --test scripts/puzzles.test.mjs
```

This exercises the shipped WASM solver and independently checks each default
puzzle's move values against exhaustive play using the web board's scoring.

## Game review

**Review game** combines replay, move analysis, and practice for completed or
unfinished games. The timeline starts at the latest recorded move. Its markers
identify suboptimal decisions: a diamond means a win or draw was lost; a dot
means a smaller final margin. Previous/next mistake buttons and keyboard-accessible
markers navigate directly to those decisions. Against the computer, markers
initially show the human player's moves; **Both players** includes the opponent.
Shared replays and local two-player games show both colors.

Opening-book positions are analyzed first. Live exact searches then run one at
a time from the last recorded decision backward toward the opening. Results
appear progressively, and scrubbing never changes that search order. Checked,
pending, and unavailable positions are distinguished; absence of a marker does
not imply an unchecked move was optimal. Without book coverage, standard-board
positions with more than sixteen empty cells are marked unavailable rather than
starting impractical early-game searches. The small board can be solved throughout.

Review uses a separate WASM worker with a smaller transposition table (32 MiB,
or the existing 8 MiB Safari limit). UI updates are batched every 100 ms; replay
positions are reconstructed once and scrubbing uses array lookups. Leaving review
terminates its worker, including a live search. Verified scores are retained in
a bounded in-memory cache, so revisiting checked positions needs no new solve.

At a verified decision, **Try another move** restores the position before that
move and accepts any equally optimal placement. **Show best move** opens a
comparison of the recorded choice and a best alternative. Example endings use
their own disposable worker while background analysis is paused, then analysis
resumes from cached results. Practice and comparisons preserve the recording.
Outcomes assume perfect play by both sides and can differ from the actual final
score.

Existing replay and review links open this combined screen, preserving the game
sequence and reviewed color. Shared game links default to both players. Review
and practice run locally without an account or an external AI service.

## Verification

Run the production build:

```sh
npm run build
```

Run ESLint:

```sh
npm run lint
```

Frontend lint can be checked separately with `npx eslint src`. Full lint currently
reports five pre-existing errors in `server/src/blunder_detector.ts` and
`server/src/verify.test.ts`.

Run behavior checks with Node 22.18+:

```sh
node --test scripts/puzzles.test.mjs scripts/phaseBot.test.mjs scripts/share-links.test.mjs scripts/game-persistence.test.mjs scripts/progressive-hints.test.mjs scripts/solver-hints.test.mjs scripts/coaching.test.mjs scripts/review-analysis.test.mjs scripts/review-worker.test.mjs
```

The current behavior suite contains 62 tests, including coaching choices checked
against independent exhaustive endgame search. Browser checks also cover the
ending animation, reduced motion, safe-piece rings, and recovery after a solver
worker crashes. Production-site checks cover shared puzzles, replays, AI play,
and saved-game reloads.

Coaching browser checks cover both player perspectives and board sizes, tied
best moves, incorrect retries, keyboard placement, exact example continuations,
review reloads, and preservation of the original game. Responsive layouts are
checked at 320, 390, and 1440 pixels; the new coaching flow has not been tested
on a physical phone.

Physical iPhone Safari checks passed for layout, the lesson, WebAssembly AI,
saved-game reloads, progressive hints, completed puzzles, and replays. These
checks activated elements through JavaScript: Safari's automation driver failed
to finish touch gestures even on an isolated plain button. The user separately
confirmed that normal finger taps work on the physical phone.

## Loading and cache updates

The homepage loads the interface without downloading solver binaries, neural
models, or opening-book data. Engines load when their game mode or hints need
them. The five-row book and both solver binaries use a runtime cache populated
on first use rather than the service worker's upfront installation cache.

The runtime cache version is derived from the actual contents of `solver.wasm`,
`solver6.wasm`, `wasm_exec.js`, and `smallgame_book.jsonl`. Changing any artifact
selects a fresh cache during the next service worker update, including builds
with uncommitted changes. Hashed neural-model asset URLs change with their
contents. Existing installations offer an update outside active games; runtime
assets needed by a new version can download again after accepting it.

The six-row book manifest is fetched network-first, and shard URLs carry its
`buildId`, so a rebuilt book is picked up on the next visit. If the book format
changes, move it to a new directory (`v4/`) and cache name together.

Workbox only cleans up its own precache. The build also emits
`sw-cache-cleanup.js`, which the service worker imports; when a new service
worker activates, it deletes every `ai-runtime-*` and `solver6-book-*` cache the
build no longer uses. Keep new cache names under those prefixes (or add the
prefix in `vite.config.ts`) so old copies get cleaned up.

Loading and worker errors preserve the current game and offer **Try again**.
A worker failure rejects outstanding requests so an opponent or hint does not
stay stuck waiting for a response.

An illustrative local test with a shared 200 KB/s connection, gzip, 150 ms
latency, and 4× CPU slowdown loaded the homepage in about 1.1 seconds and completed
the first cold AI reply in about 9.3 seconds. These measurements describe that
test environment; production devices and connections will vary.

## Sharing and video branding

**Share challenge** links to the exact initial puzzle position; the recipient's
objective is evaluated locally with the exact solver. **Share game** links to a
replay, including unfinished games. Replay controls step through the full move
sequence. Links contain only board size and legal moves, never puzzle solutions,
player names, or solver data. Shared puzzle results do not modify numbered-level
progress. Native sharing is used when available, with a clipboard fallback.

Links have the form `#/puzzle/1.6.<moves>` or `#/replay/1.6.<moves>`. Both validate
bounded legal move histories. `#/from/1.6.<moves>` (not generated in the app; used by
external pages such as the blog) shows the position and offers to start a game from
it: the visitor plays the side to move against Nightmare (the perfect opponent on the
small board). A finished position opens the replay instead, and starting replaces any
game in progress, which the page says before it happens. Replays and reviews have the
same action as **Play from move N** for the move the slider is on: it starts at once,
or goes through `#/from/` first when it would replace a game in progress. Shared puzzles support the standard board with
one to six placements left. No account or backend is needed.

`public/share-preview.png` supplies the generic social preview; hash fragments
are not sent to social crawlers, so position-specific previews are not generated.
The preview metadata targets the production domain `playblackhole.com`.

Set `VITE_VIDEO_URL` to the published YouTube URL at build time to show the
**Watch the story** footer link. It is hidden until a URL is provided:

```sh
VITE_VIDEO_URL=https://www.youtube.com/watch?v=YOUR_VIDEO_ID npm run build
```

Daily puzzles, puzzle collections, and automated coaching are intentionally deferred.

## Deploy

The site is hosted on Cloudflare (Workers static assets, configured in
`wrangler.jsonc`) at https://playblackhole.com. Build and deploy from the host
(the dev sandbox has no credentials) after a one-time `npx wrangler login`:

```sh
npm run deploy:cf
```

### Legacy WebDAV site

The old site is served under `/blackhole/`, so build with that base path, then
deploy the contents of `dist/` over WebDAV:

```sh
npm run build -- --base /blackhole/
npm run deploy
```

The deploy script defaults to:

```text
https://webdav.example.com/user/files/example.invalid/blackhole
```

Override it with `WEBDAV_URL` or `--url`:

```sh
WEBDAV_URL=https://webdav.example.com/user/files/example.invalid/blackhole npm run deploy
npm run deploy -- --url webdav.example.com/user/files/example.invalid/blackhole --dry-run
```

Authentication is read from `~/.netrc` by default. You can also set
`WEBDAV_USERNAME` and `WEBDAV_PASSWORD`. File uploads use curl's built-in
progress bar.

For a full re-upload instead of the manifest-based incremental deploy:

```sh
npm run deploy -- --full
```
