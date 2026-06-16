# Paranoia Plan — protecting the default-size opening book

> Status: **design only, not yet implemented.** Depends on the 6-row `book_v3.jsonl`
> existing. Approval of this design greenlights implementation whenever the book is ready.

## Context

The default 6-row opening book represents days of compute on an 88-core VM and must not be
scrapeable. The web app (`../black-hole-ts`) is currently 100% static and ships the **small
(5-row)** book as plain JSONL, precached for offline play — fine for the cheap 5-row book,
unacceptable for the 6-row one.

A determined user can extract any shipped file (even encrypted/packed — the key/format lives
in the client), so the only real protection is to **never ship the 6-row book**: serve
per-position best moves from a rate-limited API that holds the book server-side.

This also solves a feasibility problem: single-threaded browser WASM cannot solve a 6-row
position past book depth fast enough for interactive play. A multi-vCPU server can — book
lookup near the root, live `ParallelSolve` for the smaller, cheaper deeper subtrees.

Decisions:
- **Server-backed "Perfect AI"** opponent on the 6-row board; book + solver live on the server.
- **Strong protection:** rate-limited API; the 6-row Perfect AI is online-only. The 5-row WASM
  solver and its shipped book stay **offline, unchanged**.
- **Cloud Run** (serverless, scale-to-zero, managed TLS).

## Approach

### 1. Go move API — `cmd/server/main.go` (new, default 6-row build)

Reuses the `net/http` scaffold from `cmd/bookviz/main.go` and the bot logic from
`cmd/play/main.go` (book lookup → fall back to live solve). Endpoints:

- `POST /v1/move` — body `{ "cells": number[21] }` (piece values by triangular index, the same
  encoding the client already builds in `src/solverService.ts`). Server:
  1. `blackhole.BoardFromCells(cells)` (see §2) → reconstruct/validate the board.
  2. If game over → `400`. Else `book.Lookup(b)` → if hit, return its `BestMove`.
  3. Miss (past book depth) → `blackhole.ParallelSolve(b, false)` (multi-threaded; warm the
     process-wide TT across requests for the instance lifetime).
  - Response: `{ "move": int, "fromBook": bool }`. **Deliberately omit the score and the
    per-move `Moves` list** to minimize information leaked per request.
- `GET /healthz` — Cloud Run health/readiness.
- Handle `OPTIONS` (CORS preflight).

**Rate limiting & anti-abuse (defense in depth):**
- In-app per-IP token bucket keyed on the client IP from `X-Forwarded-For` (Cloud Run sets it).
  Implement a tiny token-bucket limiter to preserve the repo's zero-dependency stance (or add
  `golang.org/x/time/rate` — a single, well-justified dep). Return `429` when exceeded.
- **CORS** `Access-Control-Allow-Origin` restricted to the app origin (the `/blackhole` host).
- Per-instance in-memory limiting is approximate under autoscale/scale-to-zero. The robust
  upgrade is an external HTTPS LB + **Cloud Armor** per-IP throttling at the edge (no app code);
  start in-app and add Cloud Armor if abuse appears.
- Cap cost/abuse with Cloud Run `--max-instances` and `--concurrency`.

### 2. Shared board reconstruction (reuse, don't duplicate)

Extract the value→play-order reconstruction currently inlined in `cmd/wasm/main.go`
(`boardFromCells`) into `pkg/blackhole` as exported `BoardFromCells(...) (*MutableBoard, error)`.
Have **both** `cmd/wasm` and `cmd/server` call it, keeping the WASM and server paths provably
identical and avoiding drift.

### 3. Container & deploy — Cloud Run

- New `Dockerfile` (multi-stage): build the 6-row server binary, **bake `book_v3.jsonl` into
  the image**. Artifact Registry images are private, so the book stays protected; this also
  gives the fastest cold start (no GCS round-trip). A GCS-fetch-on-startup variant is a viable
  alternative for decoupled book updates.
- The server loads the **book only** (not the ~4GB TT — it wouldn't cold-start well). Past-book
  positions are solved live and cached in a process-wide TT that warms over the instance
  lifetime. (Tunable: a deeper book makes the first post-book solves cheaper.)
- New `scripts/deploy_cloudrun.sh` + notes mirroring `docs/gcp-solver.md`: build, push to
  Artifact Registry, `gcloud run deploy` with `--allow-unauthenticated` (the static app calls
  it publicly; protection comes from the rate limit/CORS above), `--max-instances`,
  `--concurrency`, multi-vCPU `--cpu`/`--memory` (for `ParallelSolve`), and `--min-instances=0`
  (scale-to-zero; note the cold-start latency tradeoff and the option to bump to 1 for a warm
  instance).

### 4. TS client — Perfect AI opponent on the 6-row board (`../black-hole-ts`)

- Extend the `Opponent` union in `src/modelService.ts` with `{ kind: 'remote'; name: string }`.
- New `src/remoteSolverService.ts`: `getRemoteMove(board): Promise<[row,col]|null>` — POSTs
  `{ cells }` to `import.meta.env.VITE_SOLVER_API_URL` + `/v1/move`, parses `{ move }`, converts
  via shared tri-coord helpers. Extract `indexFromRowCol`/`rowColFromIndex` from
  `src/solverService.ts` into `src/triCoords.ts` and reuse in both services.
- `src/ModelLoader.tsx`: add the `remote` branch to the existing dispatch (alongside `model`
  and `solver`); its loading/error UI already covers an unavailable server.
- `src/App.tsx`: on the **6-row** board offer "Perfect AI" as an opponent alongside the ONNX
  models (online-only); the 5-row board keeps the local WASM solver.
- Config: add `VITE_SOLVER_API_URL` (`.env` / `.env.production`). **Do not** precache API
  responses — workbox globs only match static assets, so `/v1/move` is naturally not cached.

## Critical files

- New: `cmd/server/main.go`, `Dockerfile`, `scripts/deploy_cloudrun.sh`;
  `../black-hole-ts/src/remoteSolverService.ts`, `../black-hole-ts/src/triCoords.ts`.
- Modify: `pkg/blackhole/board.go` (or new `board_cells.go`) for `BoardFromCells`;
  `cmd/wasm/main.go` (use the shared helper);
  `../black-hole-ts/src/{modelService.ts,ModelLoader.tsx,App.tsx,solverService.ts}`.
- Reuse: `OpeningBook.Lookup` + `LoadOpeningBook` (`pkg/blackhole/opening_book.go`),
  `ParallelSolve`/`NewMutableBoard` (`pkg/blackhole/{minmax.go,board.go}`), the bot pattern in
  `cmd/play/main.go`, and the HTTP scaffold in `cmd/bookviz/main.go`.

## Threat model (stated plainly)

The API protects the book **contents** (never shipped) and **throttles** bulk extraction; it
does not make scraping impossible. Reconstructing the book by walking the legal tree is bounded
by the rate limit, the combinatorial size of the 6-row tree, and the fact that responses omit
scores and the per-move `Moves` list. Cloud Armor + `--max-instances` bound both abuse and cost.
This is a large step up from "trivially copy a static file."

## Verification (when implemented)

1. **Local server:** `go run ./cmd/server` (6-row) with a sample `book_v3.jsonl`;
   `curl -XPOST /v1/move` with an opening-line `cells` payload → `fromBook:true` + a legal move;
   a deeper payload → `fromBook:false` from live solve; confirm score/`Moves` are absent.
   Confirm CORS headers and an `OPTIONS` 204.
2. **Rate limit:** hammer `/v1/move` past the threshold from one IP → `429`; another IP still
   succeeds.
3. **Container:** `docker build` + run locally; confirm the baked book loads and the curls pass;
   check cold-start load time is acceptable.
4. **Client e2e (`npm run dev`):** set `VITE_SOLVER_API_URL=http://localhost:PORT`, pick the
   6-row board → Perfect AI, play a full game; verify moves arrive from the API (Network tab),
   error UI shows if the server is down, and the 5-row WASM solver still works **offline**.
5. **Cloud Run:** deploy, hit `/healthz`, play through the deployed URL; verify scale-to-zero
   cold start works and the book is present; confirm `--max-instances`/`--concurrency` are set.
