/// <reference lib="webworker" />

// Web Worker that hosts the Go (WASM) Black Hole solver. It loads wasm_exec.js
// plus a board-size-specific solver binary from the app's public assets, feeds
// the solver the opening book when available, and answers solve / evaluate
// requests off the main thread. One worker is spawned per board size (5-row vs
// 6-row), each initialized with its own `rows`.

type SolveResult = { move: number; score?: number; error?: string; fromBook?: boolean; limitAborted?: boolean; earlyCutoff?: boolean };
type MoveScore = { move: number; score: number };
type EvaluateResult = { moves?: MoveScore[]; error?: string };
type BookEvaluateResult = { moves?: MoveScore[]; fromBook?: boolean; error?: string };
type BookHashResult = { hash?: string; error?: string };
type LoadBookResult = { ok?: boolean; error?: string };
// Format v3 (see black-hole-go/pkg/blackhole/book_v3.go): one layer per ply,
// each split into 2^shardBits shards by the low bits of the canonical hash.
type BookLayer = { ply: number; shardBits: number; recordBytes: number; shardEntries: number[] };
type BookManifest = {
    version: 3;
    format: "bhbook";
    buildId: string;
    keyBytes: number;
    scoreBias: number;
    layers: BookLayer[];
};

type MctsOptions = { sims?: number; maxMillis?: number; k?: number; exploration?: number; scale?: number; winloss?: boolean; seed?: number; model?: "aznet" | "alphahole" | "alphahole2" };

interface InitMessage { type: "init"; baseUrl: string; rows: number; review?: boolean }
interface SolveMessage { type: "solve"; id: number; cells: number[]; limits?: { winSeconds?: number; drawSeconds?: number; limitSeconds?: number } }
interface MctsMessage { type: "mcts"; id: number; cells: number[]; opts?: MctsOptions }
interface BookMessage { type: "book"; id: number; cells: number[] }
interface EvaluateMessage { type: "evaluate"; id: number; cells: number[] }
interface BookEvaluateMessage { type: "bookEvaluate"; id: number; cells: number[] }
type InMessage = InitMessage | SolveMessage | MctsMessage | BookMessage | EvaluateMessage | BookEvaluateMessage;

// The Go runtime registers these on the global scope once main() starts.
declare const blackHoleSolve: (cells: number[], limits?: { winSeconds?: number; drawSeconds?: number; limitSeconds?: number }) => SolveResult;
declare const blackHoleMcts: (cells: number[], opts?: MctsOptions) => { move: number; score?: number; proven?: boolean; error?: string };
declare const blackHoleBookMove: (cells: number[]) => SolveResult;
declare const blackHoleBookEvaluate: (cells: number[]) => BookEvaluateResult;
declare const blackHoleEvaluateMoves: (cells: number[]) => EvaluateResult;
declare const blackHoleLoadBook: (jsonl: string) => LoadBookResult;
declare const blackHoleSetBookShard: (ply: number, shardBits: number, shard: number, bytes: Uint8Array) => LoadBookResult;
declare const blackHoleBookHash: (cells: number[]) => BookHashResult;

// 5-row loads the smallgame book eagerly; 6-row loads hash-slice book shards
// lazily and falls back to live solving when no shard is available.
const SMALL_BOARD_ROWS = 5;
const DEFAULT_BOARD_ROWS = 6;
const SAFARI_SOLVER_TT_BITS = "20";
const SOLVER6_BOOK_DIR = "books/solver6/v3";
const SOLVER6_BOOK_MANIFEST = "manifest.json";
// Shards are about 22 KB; the hint overlay and the AI's tie-breaks look up
// neighboring plies, so keep a few recent ones instead of refetching.
const SOLVER6_SHARD_CACHE_SIZE = 64;

let ready: Promise<void> | null = null;
let workerRows = DEFAULT_BOARD_ROWS;
let workerBaseUrl = "";
let solver6BookManifest: Promise<BookManifest | null> | null = null;
// Shard fetches by path, least recently used first (Map keeps insertion order).
const solver6Shards = new Map<string, Promise<Uint8Array | null>>();
let activeSolver6Shard: string | null = null;

function waitFor(predicate: () => boolean, timeoutMs = 10000): Promise<void> {
    return new Promise((resolve, reject) => {
        const start = Date.now();
        const tick = () => {
            if (predicate()) {
                resolve();
            } else if (Date.now() - start > timeoutMs) {
                reject(new Error("timed out waiting for the solver to initialize"));
            } else {
                setTimeout(tick, 10);
            }
        };
        tick();
    });
}

async function instantiate(wasmUrl: string, importObject: WebAssembly.Imports) {
    const instantiateFromBytes = async () => {
        const bytes = await (await fetch(wasmUrl)).arrayBuffer();
        return await WebAssembly.instantiate(bytes, importObject);
    };

    // Safari can crash on first-load WASM streaming compilation in a worker.
    // Loading bytes first avoids that native path; after reload it often works
    // because the browser cache masks the initial streaming compile.
    if (isSafari()) {
        return await instantiateFromBytes();
    }

    // Prefer streaming, but fall back if the host serves .wasm without the
    // application/wasm MIME type (which makes instantiateStreaming throw).
    try {
        return await WebAssembly.instantiateStreaming(fetch(wasmUrl), importObject);
    } catch {
        return await instantiateFromBytes();
    }
}

function isSafari(): boolean {
    return /^((?!chrome|android).)*safari/i.test(navigator.userAgent);
}

async function init(baseUrl: string, rows: number, review = false): Promise<void> {
    workerRows = rows;
    workerBaseUrl = baseUrl;

    // wasm_exec.js is a classic script that assigns globalThis.Go; importing it
    // for side effects defines that global.
    await import(/* @vite-ignore */ `${baseUrl}wasm_exec.js`);

    const wasmFile = rows === SMALL_BOARD_ROWS ? "solver.wasm" : "solver6.wasm";
    const go = new (self as unknown as {
        Go: new () => {
            importObject: WebAssembly.Imports;
            env: Record<string, string>;
            run: (i: WebAssembly.Instance) => void;
        }
    }).Go();
    if (rows !== SMALL_BOARD_ROWS && (isSafari() || review)) {
        // The default 6-row WASM table is 2^24 uint64s (~128 MiB before Go
        // overhead). Safari is prone to killing/reloading the page process on
        // that first cold allocation; use a much smaller browser table there
        // (2^20 uint64s, ~8 MiB before overhead).
        // Review is an additional worker; cap its table at ~32 MiB, or the
        // existing ~8 MiB Safari limit, instead of doubling the 128 MiB table.
        go.env = { ...go.env, TT_BITS: isSafari() ? SAFARI_SOLVER_TT_BITS : '22' };
    }
    const result = await instantiate(`${baseUrl}${wasmFile}`, go.importObject);
    // main() blocks forever (select{}); do not await go.run.
    go.run(result.instance);

    await waitFor(() => typeof (self as unknown as { blackHoleSolve?: unknown }).blackHoleSolve === "function");

    // The 5-row book is small enough to load eagerly. The 6-row book is sharded
    // and loaded on demand before solve requests.
    if (rows === SMALL_BOARD_ROWS) {
        try {
            const res = await fetch(`${baseUrl}smallgame_book.jsonl`);
            if (res.ok) {
                blackHoleLoadBook(await res.text());
            }
        } catch {
            // ignore: fall back to live solve
        }
    }
}

async function getSolver6BookManifest(): Promise<BookManifest | null> {
    if (!solver6BookManifest) {
        solver6BookManifest = (async () => {
            try {
                const res = await fetch(`${workerBaseUrl}${SOLVER6_BOOK_DIR}/${SOLVER6_BOOK_MANIFEST}`);
                if (!res.ok) {
                    return null;
                }
                const manifest = await res.json() as BookManifest;
                if (
                    manifest.version !== 3 ||
                    manifest.format !== "bhbook" ||
                    manifest.keyBytes !== 6 ||
                    manifest.scoreBias !== 8 ||
                    typeof manifest.buildId !== "string" ||
                    !Array.isArray(manifest.layers)
                ) {
                    return null;
                }
                return manifest;
            } catch {
                return null;
            }
        })();
    }
    return solver6BookManifest;
}

// Must match BookV3ShardPath in book_v3.go.
function shardPath(ply: number, shardBits: number, shard: number): string {
    const digits = Math.max(Math.ceil(shardBits / 4), 1);
    return `p${ply}/${shard.toString(16).padStart(digits, "0")}.bin`;
}

// buildId makes each build's shard URLs distinct, so the service worker's
// cache-first shard cache can never serve a shard from another build. The
// cache holds promises so concurrent requests for one shard share a fetch.
function fetchSolver6Shard(path: string, buildId: string): Promise<Uint8Array | null> {
    let pending = solver6Shards.get(path);
    if (pending) {
        solver6Shards.delete(path);
    } else {
        pending = (async () => {
            try {
                const res = await fetch(`${workerBaseUrl}${SOLVER6_BOOK_DIR}/${path}?v=${buildId}`);
                return res.ok ? new Uint8Array(await res.arrayBuffer()) : null;
            } catch {
                return null;
            }
        })();
        // Don't keep failures, so a later request can retry.
        pending.then((bytes) => {
            if (!bytes && solver6Shards.get(path) === pending) {
                solver6Shards.delete(path);
            }
        });
        if (solver6Shards.size >= SOLVER6_SHARD_CACHE_SIZE) {
            solver6Shards.delete(solver6Shards.keys().next().value!);
        }
    }
    solver6Shards.set(path, pending);
    return pending;
}

type Solver6Shard = { path: string; ply: number; shardBits: number; shard: number; bytes: Uint8Array };

// Fetches the book shard that covers cells. Returns null when the book has no
// entry there (no layer for the ply, an empty shard, or a failed fetch), so
// callers can skip the lookup.
async function fetchSolver6BookShard(cells: number[]): Promise<Solver6Shard | null> {
    if (workerRows !== DEFAULT_BOARD_ROWS || typeof blackHoleSetBookShard !== "function") {
        return null;
    }

    const manifest = await getSolver6BookManifest();
    if (!manifest) {
        return null;
    }

    const ply = cells.filter((v) => v !== 0).length;
    const layer = manifest.layers.find((l) => l.ply === ply);
    if (!layer) {
        return null;
    }

    const hashResult = blackHoleBookHash(cells);
    if (hashResult.error || !hashResult.hash) {
        return null;
    }
    // shardBits is at most 16, so the last four hex digits hold the shard.
    const shard = parseInt(hashResult.hash.slice(-4), 16) & ((1 << layer.shardBits) - 1);
    if (!(layer.shardEntries[shard] > 0)) {
        return null;
    }

    const path = shardPath(ply, layer.shardBits, shard);
    const bytes = await fetchSolver6Shard(path, manifest.buildId);
    return bytes ? { path, ply, shardBits: layer.shardBits, shard, bytes } : null;
}

// Makes shard the solver's active shard. Call it in the same synchronous block
// as the lookup: requests run concurrently, so another one may have switched
// shards while this one awaited its fetch.
function activateSolver6Shard(shard: Solver6Shard | null): boolean {
    if (!shard) {
        return false;
    }
    if (shard.path !== activeSolver6Shard) {
        if (!blackHoleSetBookShard(shard.ply, shard.shardBits, shard.shard, shard.bytes).ok) {
            return false;
        }
        activeSolver6Shard = shard.path;
    }
    return true;
}

self.onmessage = (event: MessageEvent<InMessage>) => {
    const msg = event.data;
    if (msg.type === "init") {
        ready = init(msg.baseUrl, msg.rows, msg.review);
        ready.then(
            () => self.postMessage({ type: "ready" }),
            (err: unknown) => self.postMessage({ type: "ready", error: String(err) }),
        );
        return;
    }
    if (msg.type === "solve") {
        const run = ready ?? Promise.reject(new Error("solver not initialized"));
        run.then(async () => {
            activateSolver6Shard(await fetchSolver6BookShard(msg.cells));
            const result = blackHoleSolve(msg.cells, msg.limits);
            self.postMessage({ type: "result", id: msg.id, ...result });
        }).catch((err: unknown) => {
            self.postMessage({ type: "result", id: msg.id, move: -1, error: String(err) });
        });
        return;
    }
    if (msg.type === "mcts") {
        const run = ready ?? Promise.reject(new Error("solver not initialized"));
        run.then(() => {
            const result = blackHoleMcts(msg.cells, msg.opts);
            self.postMessage({ type: "result", id: msg.id, ...result });
        }).catch((err: unknown) => {
            self.postMessage({ type: "result", id: msg.id, move: -1, error: String(err) });
        });
        return;
    }
    if (msg.type === "book") {
        const run = ready ?? Promise.reject(new Error("solver not initialized"));
        run.then(async () => {
            const shard = await fetchSolver6BookShard(msg.cells);
            const result = activateSolver6Shard(shard)
                ? blackHoleBookMove(msg.cells)
                : { move: -1, fromBook: false };
            self.postMessage({ type: "result", id: msg.id, ...result });
        }).catch((err: unknown) => {
            self.postMessage({ type: "result", id: msg.id, move: -1, error: String(err) });
        });
        return;
    }
    if (msg.type === "evaluate") {
        const run = ready ?? Promise.reject(new Error("solver not initialized"));
        run.then(() => {
            const result = blackHoleEvaluateMoves(msg.cells);
            self.postMessage({ type: "result", id: msg.id, move: -1, ...result });
        }).catch((err: unknown) => {
            self.postMessage({ type: "result", id: msg.id, move: -1, error: String(err) });
        });
        return;
    }
    if (msg.type === "bookEvaluate") {
        const run = ready ?? Promise.reject(new Error("solver not initialized"));
        run.then(async () => {
            const shard = await fetchSolver6BookShard(msg.cells);
            const result = activateSolver6Shard(shard)
                ? blackHoleBookEvaluate(msg.cells)
                : { moves: [], fromBook: false };
            self.postMessage({ type: "result", id: msg.id, move: -1, ...result });
        }).catch((err: unknown) => {
            self.postMessage({ type: "result", id: msg.id, move: -1, error: String(err) });
        });
    }
};
