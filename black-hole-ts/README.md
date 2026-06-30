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

Build the app, then deploy the contents of `dist/` over WebDAV:

```sh
npm run build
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
