import { Board } from "./black_hole_game";

// Drives the Go (WASM) perfect solver, which runs in a Web Worker so the UI
// stays responsive. Mirrors the lazy-singleton shape of modelService's
// getModelSession: a worker is created and initialized once per board size on
// first use (5-row and 6-row need different WASM binaries).

const base = import.meta.env.BASE_URL.endsWith("/")
    ? import.meta.env.BASE_URL
    : `${import.meta.env.BASE_URL}/`;

interface MoveScore {
    move: number;
    score: number;
}
interface ResultMessage {
    type: "result";
    id: number;
    move: number;
    score?: number;
    moves?: MoveScore[];
    error?: string;
}
interface ReadyMessage {
    type: "ready";
    error?: string;
}
type WorkerMessage = ResultMessage | ReadyMessage;

interface SolverHandle {
    worker: Worker;
    ready: Promise<void>;
}

// One solver worker per board size; each loads its own WASM binary.
const handles = new Map<number, SolverHandle>();
let nextRequestId = 0;
const pending = new Map<number, (result: ResultMessage) => void>();

function getHandle(rows: number): SolverHandle {
    const existing = handles.get(rows);
    if (existing) {
        return existing;
    }

    const worker = new Worker(new URL("./solver.worker.ts", import.meta.url), { type: "module" });

    let resolveReady!: () => void;
    let rejectReady!: (err: Error) => void;
    const ready = new Promise<void>((resolve, reject) => {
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

    worker.postMessage({ type: "init", baseUrl: base, rows });

    const handle: SolverHandle = { worker, ready };
    handles.set(rows, handle);
    return handle;
}

/** Eagerly create and initialize the solver for the given board. Resolves once ready. */
export function getSolverReady(board: Board): Promise<void> {
    return getHandle(board.rows).ready;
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

/** Flatten a board into the triangular cell array the solver expects. */
function cellsOf(board: Board): number[] {
    const cells = new Array<number>(board.cellCount).fill(0);
    for (let row = 0; row < board.rows; row++) {
        for (let col = 0; col <= row; col++) {
            cells[indexFromRowCol(row, col)] = board.at(row, col);
        }
    }
    return cells;
}

/** Send one request to the board's worker and await its result. */
async function request(board: Board, type: "solve" | "evaluate"): Promise<ResultMessage> {
    const handle = getHandle(board.rows);
    await handle.ready;
    const cells = cellsOf(board);
    const id = nextRequestId++;
    const result = await new Promise<ResultMessage>((resolve) => {
        pending.set(id, resolve);
        handle.worker.postMessage({ type, id, cells });
    });
    if (result.error) {
        throw new Error(result.error);
    }
    return result;
}

/**
 * Asks the solver for the best move on the current board.
 * @returns the chosen cell as [row, col], or null if no move is available.
 */
export async function getSolverMove(board: Board): Promise<[number, number] | null> {
    const result = await request(board, "solve");
    if (result.move < 0) {
        return null;
    }
    return rowColFromIndex(result.move);
}

/**
 * Evaluates every legal move on the current board. Returns each empty cell with
 * the perfect-play final score of playing there (P1-positive: positive favors
 * player 1, negative favors player 2, 0 is a draw).
 */
export async function getSolverMoveScores(
    board: Board,
): Promise<{ row: number; col: number; score: number }[]> {
    const result = await request(board, "evaluate");
    return (result.moves ?? []).map(({ move, score }) => {
        const [row, col] = rowColFromIndex(move);
        return { row, col, score };
    });
}
