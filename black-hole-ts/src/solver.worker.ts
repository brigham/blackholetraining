/// <reference lib="webworker" />

// Web Worker that hosts the Go (WASM) Black Hole solver for the small board.
// It loads wasm_exec.js + solver.wasm from the app's public assets, feeds the
// solver the opening book, and answers solve requests off the main thread.

type SolveResult = { move: number; score?: number; error?: string; fromBook?: boolean };

interface InitMessage { type: "init"; baseUrl: string }
interface SolveMessage { type: "solve"; id: number; cells: number[] }
type InMessage = InitMessage | SolveMessage;

// The Go runtime registers these on the global scope once main() starts.
declare const blackHoleSolve: (cells: number[]) => SolveResult;
declare const blackHoleLoadBook: (jsonl: string) => unknown;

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
    // Prefer streaming, but fall back if the host serves .wasm without the
    // application/wasm MIME type (which makes instantiateStreaming throw).
    try {
        return await WebAssembly.instantiateStreaming(fetch(wasmUrl), importObject);
    } catch {
        const bytes = await (await fetch(wasmUrl)).arrayBuffer();
        return await WebAssembly.instantiate(bytes, importObject);
    }
}

async function init(baseUrl: string): Promise<void> {
    // wasm_exec.js is a classic script that assigns globalThis.Go; importing it
    // for side effects defines that global.
    await import(/* @vite-ignore */ `${baseUrl}wasm_exec.js`);

    const go = new (self as unknown as { Go: new () => { importObject: WebAssembly.Imports; run: (i: WebAssembly.Instance) => void } }).Go();
    const result = await instantiate(`${baseUrl}solver.wasm`, go.importObject);
    // main() blocks forever (select{}); do not await go.run.
    go.run(result.instance);

    await waitFor(() => typeof (self as unknown as { blackHoleSolve?: unknown }).blackHoleSolve === "function");

    // Load the opening book if present; live solving still works without it.
    try {
        const res = await fetch(`${baseUrl}smallgame_book.jsonl`);
        if (res.ok) {
            blackHoleLoadBook(await res.text());
        }
    } catch {
        // ignore: fall back to live solve
    }
}

self.onmessage = (event: MessageEvent<InMessage>) => {
    const msg = event.data;
    if (msg.type === "init") {
        ready = init(msg.baseUrl);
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
    }
};
