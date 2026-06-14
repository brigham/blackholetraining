import { Board } from "./black_hole_game";

// Drives the Go (WASM) perfect solver, which runs in a Web Worker so the UI
// stays responsive. Mirrors the lazy-singleton shape of modelService's
// getModelSession: the worker is created and initialized once on first use.

const base = import.meta.env.BASE_URL.endsWith("/")
    ? import.meta.env.BASE_URL
    : `${import.meta.env.BASE_URL}/`;

interface ResultMessage {
    type: "result";
    id: number;
    move: number;
    score?: number;
    error?: string;
}
interface ReadyMessage {
    type: "ready";
    error?: string;
}
type WorkerMessage = ResultMessage | ReadyMessage;

let worker: Worker | null = null;
let readyPromise: Promise<void> | null = null;
let nextRequestId = 0;
const pending = new Map<number, (result: ResultMessage) => void>();

function getWorker(): Worker {
    if (worker) {
        return worker;
    }
    worker = new Worker(new URL("./solver.worker.ts", import.meta.url), { type: "module" });

    let resolveReady!: () => void;
    let rejectReady!: (err: Error) => void;
    readyPromise = new Promise<void>((resolve, reject) => {
        resolveReady = resolve;
        rejectReady = reject;
    });

    worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
        const msg = event.data;
        if (msg.type === "ready") {
            if (msg.error) {
                rejectReady(new Error(msg.error));
            } else {
                resolveReady();
            }
            return;
        }
        if (msg.type === "result") {
            const resolve = pending.get(msg.id);
            if (resolve) {
                pending.delete(msg.id);
                resolve(msg);
            }
        }
    };
    worker.onerror = (event) => {
        rejectReady(new Error(event.message || "solver worker failed to load"));
    };

    worker.postMessage({ type: "init", baseUrl: base });
    return worker;
}

/** Eagerly create and initialize the solver. Resolves once it's ready. */
export function getSolverReady(): Promise<void> {
    getWorker();
    return readyPromise!;
}

/** Flattened cell index for a triangular board: row*(row+1)/2 + col. */
function indexFromRowCol(row: number, col: number): number {
    return row * (row + 1) / 2 + col;
}

function rowColFromIndex(idx: number): [number, number] {
    const row = Math.floor((Math.sqrt(8 * idx + 1) - 1) / 2);
    const col = idx - row * (row + 1) / 2;
    return [row, col];
}

/**
 * Asks the solver for the best move on the current board.
 * @returns the chosen cell as [row, col], or null if no move is available.
 */
export async function getSolverMove(board: Board): Promise<[number, number] | null> {
    const w = getWorker();
    await readyPromise;

    const cells = new Array<number>(board.cellCount).fill(0);
    for (let row = 0; row < board.rows; row++) {
        for (let col = 0; col <= row; col++) {
            cells[indexFromRowCol(row, col)] = board.at(row, col);
        }
    }

    const id = nextRequestId++;
    const result = await new Promise<ResultMessage>((resolve) => {
        pending.set(id, resolve);
        w.postMessage({ type: "solve", id, cells });
    });

    if (result.error) {
        throw new Error(result.error);
    }
    if (result.move < 0) {
        return null;
    }
    return rowColFromIndex(result.move);
}
