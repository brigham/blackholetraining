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

To point telemetry submissions at the Cloud Run telemetry service, set
`VITE_TELEMETRY_URL` while building:

```sh
VITE_TELEMETRY_URL=https://black-hole-telemetry-...run.app/losses npm run build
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

The 6-row book is too large to serve as one raw JSONL file. Its canonical local
copy is shared at the repository root:

```text
opening-book/book_v3.jsonl
```

Refresh the shared book and ply-5 task results from GCS with:

```sh
npm run book:download
```

Then split it into shards keyed by the final three hash characters (`[13:16]`)
under `public/books/solver6/`:

```sh
npm run split:solver6-book -- --force
```

The splitter writes:

- `public/books/solver6/manifest-v2.json`
- `public/books/solver6/v2-<hash-slice>.jsonl`

The manifest includes `minPly` and `maxPly`. The UI uses that range for the
partial-book opponent: it plays random moves before the covered range, book moves
when available, and exact minmax after the book's max ply.

Useful splitter options:

```sh
npm run split:solver6-book -- --input ../opening-book/book_v3.jsonl --results ../opening-book/results --out public/books/solver6 --slice-length 3 --force
```

## Endgame Puzzles

The start screen offers **Puzzles** and **Freeplay**. Puzzles opens the challenges
directly; Freeplay opens the game setup and offers **Resume game** when a game is
unfinished. Both modes can return to the start screen, and visiting puzzles
preserves an unfinished freeplay game.

Choose **Puzzles** on the start screen. Ten levels on the standard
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

## Verification

Run the production build:

```sh
npm run build
```

Run ESLint:

```sh
npm run lint
```

At the time of writing, lint may still report unrelated existing issues in
`server/` and `src/Tutorial.tsx`; the build is the primary check for frontend
type and bundle correctness.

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
