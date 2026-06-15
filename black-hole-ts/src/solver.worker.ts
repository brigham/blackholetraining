/// <reference lib="webworker" />

// Web Worker that hosts the Go (WASM) Black Hole solver. It loads wasm_exec.js
// plus a board-size-specific solver binary from the app's public assets, feeds
// the solver the opening book when available, and answers solve / evaluate
// requests off the main thread. One worker is spawned per board size (5-row vs
// 6-row), each initialized with its own `rows`.

type SolveResult = { move: number; score?: number; error?: string; fromBook?: boolean };
type MoveScore = { move: number; score: number };
type EvaluateResult = { moves?: MoveScore[]; error?: string };

interface InitMessage { type: "init"; baseUrl: string; rows: number }
interface SolveMessage { type: "solve"; id: number; cells: number[] }
interface EvaluateMessage { type: "evaluate"; id: number; cells: number[] }
type InMessage = InitMessage | SolveMessage | EvaluateMessage;

// The Go runtime registers these on the global scope once main() starts.
declare const blackHoleSolve: (cells: number[]) => SolveResult;
declare const blackHoleEvaluateMoves: (cells: number[]) => EvaluateResult;
declare const blackHoleLoadBook: (jsonl: string) => unknown;

// 5-row uses the smallgame build + opening book; 6-row uses solver6.wasm and
// solves live (no book — hints are only requested in the late game).
const SMALL_BOARD_ROWS = 5;
const SAFARI_SOLVER_TT_BITS = "20";

let ready: Promise<void> | null = null;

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

async function init(baseUrl: string, rows: number): Promise<void> {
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
    if (rows !== SMALL_BOARD_ROWS && isSafari()) {
        // The default 6-row WASM table is 2^24 uint64s (~128 MiB before Go
        // overhead). Safari is prone to killing/reloading the page process on
        // that first cold allocation; use a much smaller browser table there
        // (2^20 uint64s, ~8 MiB before overhead).
        go.env = { ...go.env, TT_BITS: SAFARI_SOLVER_TT_BITS };
    }
    const result = await instantiate(`${baseUrl}${wasmFile}`, go.importObject);
    // main() blocks forever (select{}); do not await go.run.
    go.run(result.instance);

    await waitFor(() => typeof (self as unknown as { blackHoleSolve?: unknown }).blackHoleSolve === "function");

    // Only the 5-row build has an opening book; 6-row solves live.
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

self.onmessage = (event: MessageEvent<InMessage>) => {
    const msg = event.data;
    if (msg.type === "init") {
        ready = init(msg.baseUrl, msg.rows);
        ready.then(
            () => self.postMessage({ type: "ready" }),
            (err: unknown) => self.postMessage({ type: "ready", error: String(err) }),
        );
        return;
    }
    if (msg.type === "solve") {
        const run = ready ?? Promise.reject(new Error("solver not initialized"));
        run.then(() => {
            const result = blackHoleSolve(msg.cells);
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
    }
};
