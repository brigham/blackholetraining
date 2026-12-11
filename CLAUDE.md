# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A polyglot monorepo for **Black Hole**, a two-player game on a triangular board
(rows of cells; players alternately place numbered pieces, scoring the pieces
adjacent to the final empty "black hole" cell). The repo trains AI to play it,
solves it exactly, and serves a web app to play against the results. The four
subprojects are loosely coupled and built/tested independently:

| Path | Stack | Role |
|------|-------|------|
| `black-hole-go` | Go (+ WASM) | Exact minmax solver, opening-book generation. **Source of truth for game rules.** |
| `black-hole-py` | Python / PyTorch / Stable-Baselines3 | RL training (MaskablePPO), self-play, model export to ONNX. |
| `black-hole-board` | TS npm package (`@brigh-am/black-hole-board`) | Pure game model + React SVG board components. No AI/solver/WASM. |
| `black-hole-ts` | Vite + React (TS) | The playable web app, plus `server/` (Express telemetry on Cloud Run). |

Note that the game model (`black_hole_game.ts`) is reimplemented in several
places (Go, Python, the board package, the TS app, the server). They must agree
on rules; when changing game logic, check for parallel copies.

## Cross-project artifact flow

The TS app consumes build outputs from the Go repo — they are not imported, they
are copied as static runtime assets into `black-hole-ts/public/`:

- Go WASM solvers (`solver.wasm` 5-row / `solver6.wasm` 6-row) + `wasm_exec.js`
- Opening books (5-row `smallgame_book.jsonl`; 6-row binary format v3 under `public/books/solver6/v3/`)

The raw 6-row opening book and solve_v4 task results live in the shared top-level
`opening-book/` directory. Use `GCS_BUCKET=your-bucket bash opening-book/download.sh` to refresh them
from GCS (it fetches every layer in `RESULTS_PREFIXES`); do not create
project-local copies under Go or TypeScript.

Opening-book layering: the GCS `book_v3.jsonl` covers **plies 0–4 only**; the
ply-5 layer lives in `opening-book/results/task_*.json` (one shard per
`solve_v4` task) and is merged at consumption time by
`black-hole-go/cmd/build_book_v3` (`cd black-hole-ts && npm run book:build`),
which writes the web book in format v3 (`pkg/blackhole/book_v3.go`). A local
`book_v3.jsonl` that already contains ply-5 entries is a historical pre-merged
copy — running `download.sh` replaces it with the plies-0–4 GCS version, moving
any local file that differs aside as `book_v3.jsonl.bak.<timestamp>`. The
builder checks every entry, verifies the new book against the JSON lookup in
all six orientations, builds in a staging dir, and refuses to replace a book
with a smaller one (fewer entries or lower max ply) unless passed
`-allow-shrink`.
The task shards cover all 406,920 canonical ply-5 positions (the book is
complete through ply 5); check with `cd black-hole-go && go run
./cmd/validate_ply5`, which fails if any ply-4 child is missing.

Deeper layers are solved with `solve_v4 --ply=N` (scripts: `SOLVE_V4_PLY`) and
stored under `results_ply<N>/` (GCS and `opening-book/`) so they never collide
with ply 5's `results/`; validate with `go run ./cmd/validate_ply5 -ply=N`,
which cross-checks against the ply N-1 task results.

Regenerate from the Go repo via `cd black-hole-ts && npm run build:solver`
(expects `../black-hole-go`, override with `GO_REPO=`; add `-- --book` for the
5-row book). `black-hole-ts` depends on `black-hole-board` via a `file:` path, so
rebuild the board package after editing it.

The 5-row game is fully solved (build tag `smallgame`, `BoardRows = 5`); the
6-row game (default build, `BoardRows = 6`) uses a partial opening book — see
`black-hole-ts/README.md` for the book-splitting workflow.

## Dev sandbox

Development normally happens inside a hardened container (Apple `container`) so a
compromised npm/PyPI/Go dependency can't reach host secrets. Shared tooling lives
in `~/Projects/devsandbox`; this repo carries only the `./dev` wrapper,
`devsandbox.toml`, and `.devsandbox/Containerfile` (adds the x86_64 musl Rust
target for cross-compiling the solve_v4 worker). See `CONTAINER.md`. The sandbox has **no push credentials by
design** — commit inside, push from the host.

```sh
./dev doctor    # check prerequisites + resolved config
./dev           # shell in the sandbox (first run: build image + install deps)
./dev serve     # black-hole-ts dev server (vite --host)
./dev ip        # container IP / port mapping
./dev deps      # re-run all deps-install steps
```

You can also run the per-subproject commands below directly on the host.

## Commands

### black-hole-ts (web app)
```sh
npm run dev        # vite dev server on :5173 (loads artifacts from public/)
npm run build      # tsc -b && vite build  — primary correctness check
npm run lint       # eslint (may report known pre-existing issues in server/ and Tutorial.tsx)
npm run deploy     # build dist/ then upload over WebDAV (~/.netrc auth)
npm run deploy:cf  # build dist/ then `wrangler deploy` to playblackhole.com (Cloudflare; run on host)
```
Telemetry is inactive for now: nothing calls `src/telemetry.ts`, so
`VITE_TELEMETRY_URL=...` has no effect (it used to point submissions at the
Cloud Run service). Features hidden from production are build-time flags in
`src/features.ts`; see the README's "Feature flags" table.

### black-hole-ts/server (telemetry)
```sh
npm run dev        # tsx watch src/index.ts → :8080
npm run typecheck  # tsc -b --noEmit
npm test           # tsx --test src/*.test.ts
```
Verifies and stores "human beats model" game records; runs ONNX inference
(`onnxruntime-node`) and writes to BigQuery.

### black-hole-board (npm package)
```sh
npm run build      # tsup → dist/ (root export + /game pure-model subpath)
npm run dev        # tsup --watch
npm run typecheck
npm run playground # vite examples/
```

### black-hole-go (solver)
```sh
make build         # all native CLIs into bin/
make test          # go test ./...
make wasm          # 5-row solver.wasm (smallgame build tag)
make <cmd>         # build one cmd/, e.g. make solve_v4, make play
```
Core logic is `pkg/blackhole/`. There are multiple solver generations
(`cmd/solve`, `solve_v2`..`solve_v4`); `solve_v4` is the newest.

### black-hole-py (training)
```sh
uv sync                          # install (Python 3.13, hash-pinned via uv.lock)
uv run python train2.py          # current training entrypoint (MaskablePPO + W&B)
uv run pytest                    # all tests (files named *_test.py)
uv run pytest black_hole_env/envs/black_hole_plane_env_test.py   # single file
```
`black_hole_env/` is the Gymnasium env + wrappers (opponent injection, symmetry
augmentation, regret shaping); `black_hole/` is the policy/CNN, bots, and minmax
(numba-accelerated). `train2.py` is newer than `train.py`. Models export to ONNX
for the web app/server (`scripts/export_*.py`).

## Conventions

- **Don't create branches proactively.** Work on the current branch unless the
  user explicitly asks to branch. (And push happens from the host, not here.)
- npm subprojects pin exact versions and `ignore-scripts` via `.npmrc`; keep
  installs reproducible (`npm ci`, `uv sync --frozen`).
