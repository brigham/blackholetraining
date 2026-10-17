import type {InferenceSession} from "onnxruntime-web";
import {Board, around} from "./black_hole_game";
import {MODEL_REGISTRY, type ModelArch, type ModelDifficulty} from "./modelRegistry";
import type {MctsModel} from "./solverService";

// Models are imported as URL assets so that only the models referenced here are
// emitted into the build output (files in public/ would all be copied verbatim).
import modelV0Url from "./models/maskable_ppo_black_hole_model_v0.ort?url";
import modelV12Url from "./models/maskable_ppo_black_hole_model_v12.ort?url";
import modelV30Url from "./models/maskable_ppo_black_hole_model_v30.ort?url";
import modelGen2Url from "./models/maskable_ppo_2_black_hole_model_v2aa.ort?url";

type OrtRuntime = typeof import("onnxruntime-web/wasm");

// ONNX Runtime is by far the largest JavaScript dependency in the app. Load
// the CPU/WASM entry only when a model opponent is actually selected; solver,
// opening-book, and two-player games do not need it.
let runtimePromise: Promise<OrtRuntime> | null = null;

function getRuntime(): Promise<OrtRuntime> {
    runtimePromise ??= import("onnxruntime-web/wasm");
    return runtimePromise;
}

// Use a module-level variable to hold the promise.
// This ensures the loading process is only ever started once for the same model.
let sessionPromise: Promise<InferenceSession> | null = null;
let currentModelPath: string | null = null;

export interface ModelDetails {
    id: string;
    path: string;
    /** Display label retained for existing UI. Use `id` for stable identity. */
    name: string;
    difficulty: ModelDifficulty;
    arch: ModelArch;
}

/**
 * An AI opponent: either an ONNX model (default 6-row board) or the Go WASM
 * perfect solver (small board). Both ultimately yield a [row, col] move.
 */
export type Opponent =
    | { kind: 'model'; model: ModelDetails }
    | { kind: 'book-easy'; name: string }
    | { kind: 'book-medium'; name: string }
    | { kind: 'book-hard'; name: string }
    | { kind: 'book-nightmare'; name: string }
    | { kind: 'book-random'; name: string }
    | { kind: 'solver'; name: string }
    | { kind: 'phase'; name: string }
    | { kind: 'mcts'; name: string; sims?: number; maxMillis?: number; k?: number; model?: MctsModel };

const MODEL_URLS: Record<string, string> = {
    "maskable_ppo_black_hole_model_v0.ort": modelV0Url,
    "maskable_ppo_black_hole_model_v12.ort": modelV12Url,
    "maskable_ppo_black_hole_model_v30.ort": modelV30Url,
    "maskable_ppo_2_black_hole_model_v2aa.ort": modelGen2Url,
};

export const MODELS: ModelDetails[] = MODEL_REGISTRY.map(model => {
    const path = MODEL_URLS[model.file];
    if (!path) {
        throw new Error(`Missing model asset URL for ${model.file}`);
    }
    return {
        id: model.id,
        path,
        name: model.label,
        difficulty: model.difficulty,
        arch: model.arch,
    };
});

/**
 * Loads the ONNX session. Implemented as a singleton per model path to ensure the model
 * is only loaded once during the application's lifecycle, unless the path changes.
 * @param modelPath The path to the model to load.
 * @returns A promise that resolves to the InferenceSession.
 */
export function getModelSession(modelPath: string): Promise<InferenceSession> {
    if (sessionPromise && currentModelPath === modelPath) {
        return sessionPromise;
    }
    
    currentModelPath = modelPath;
    sessionPromise = getRuntime().then(({InferenceSession}) =>
        InferenceSession.create(modelPath, {executionProviders: ['cpu']}));
    
    return sessionPromise;
}

/**
 * Runs inference on the provided board state to determine the best move.
 * @param board The current game board.
 * @param model The details of the model to use.
 * @returns A promise that resolves to the chosen cell [row, col] or null if no move is possible.
 */
export async function runInference(board: Board, model: ModelDetails): Promise<[number, number] | null> {
    const [runtime, session] = await Promise.all([
        getRuntime(),
        getModelSession(model.path),
    ]);

    const handlers = ARCH_HANDLERS[model.arch];
    if (!handlers) {
        throw new Error(`No handlers defined for architecture: ${model.arch}`);
    }

    // 1. Prepare model input
    const feeds = handlers.prepareInput(board, runtime);

    // 2. Run model
    const results = await session.run(feeds);

    // 3. Process model output to find the best valid move
    return handlers.processOutput(board, results);
}

interface ArchHandlers {
    prepareInput: (board: Board, runtime: OrtRuntime) => InferenceSession.OnnxValueMapType;
    processOutput: (board: Board, results: InferenceSession.ReturnType) => [number, number] | null;
}

function cnnProcessOutput(board: Board, results: InferenceSession.ReturnType): [number, number] | null {
    const outputData = results.output.data as Float32Array;
    let bestMove: [number, number] | null = null;
    let maxLogit = -Infinity;
    for (let row = 0; row < 6; row++) {
        for (let col = 0; col <= row; col++) {
            const i = row * 6 + col;
            if (board.at(row, col) === 0 && outputData[i] > maxLogit) {
                maxLogit = outputData[i];
                bestMove = [row, col];
            }
        }
    }
    return bestMove;
}

const ARCH_HANDLERS: Record<ModelArch, ArchHandlers> = {
    'ARCH_128_x_128': {
        prepareInput: (board: Board, {Tensor}) => {
            // The model expects the board state from the perspective of the current player.
            // The AI (player -1 or 1) needs to see the board from its perspective.
            const sign = board.nextMove();
            const values: number[] = [];
            for (let row = 0; row < 6; row++) {
                for (let col = 0; col <= row; col++) {
                    values.push(sign * board.at(row, col));
                }
            }
            const inputTensor = new Tensor('float32', Float32Array.from(values), [1, 21]);
            return {input: inputTensor};
        },
        processOutput: (board: Board, results: InferenceSession.ReturnType) => {
            const outputData = results.output.data as Float32Array;

            let bestMove: [number, number] | null = null;
            let maxLogit = -Infinity;
            let i = 0;
            for (let row = 0; row < 6; row++) {
                for (let col = 0; col <= row; col++) {
                    // The move is valid only if the cell is empty.
                    if (board.at(row, col) === 0 && outputData[i] > maxLogit) {
                        maxLogit = outputData[i];
                        bestMove = [row, col];
                    }
                    i++;
                }
            }

            return bestMove;
        }
    },
    'ARCH_CNN_23_6_6': {
        prepareInput: (board: Board, {Tensor}) => {
            const result = new Float32Array(23 * 6 * 6);
            
            // Planes matching BlackHolePlaneEnv:
            // 0-9: Player 1's pieces (1-10)
            // 10-19: Player 2's pieces (-1 to -10)
            // 20: Empty spots
            // 21: Valid board mask (static lower triangle)
            // 22: Current turn (1 if P1 turn, 0 if P2 turn)
            
            const p1Offset = 0;
            const p2Offset = 10;
            const emptyOffset = 20;
            const maskOffset = 21;
            const turnOffset = 22;

            const nextMove = board.nextMove();
            const isP1Turn = nextMove > 0;

            for (let row = 0; row < 6; row++) {
                for (let col = 0; col < 6; col++) {
                    const getIdx = (p: number, r: number, c: number) => p * 36 + r * 6 + c;
                    
                    const isValid = col <= row;
                    if (isValid) {
                        result[getIdx(maskOffset, row, col)] = 1;
                        
                        const val = board.at(row, col);
                        if (val === 0) {
                            result[getIdx(emptyOffset, row, col)] = 1;
                        } else if (val > 0) {
                            // Player 1 piece (1-10)
                            result[getIdx(p1Offset + (val - 1), row, col)] = 1;
                        } else if (val < 0) {
                            // Player 2 piece (-1 to -10)
                            result[getIdx(p2Offset + (Math.abs(val) - 1), row, col)] = 1;
                        }
                    }
                    
                    if (isP1Turn) {
                        result[getIdx(turnOffset, row, col)] = 1;
                    }
                }
            }

            const inputTensor = new Tensor('float32', result, [1, 23, 6, 6]);
            return {input: inputTensor};
        },
        processOutput: cnnProcessOutput,
    },
    'ARCH_CNN_26_6_6': {
        prepareInput: (board: Board, {Tensor}) => {
            const result = new Float32Array(26 * 6 * 6);
            const getIdx = (p: number, r: number, c: number) => p * 36 + r * 6 + c;

            const nextMove = board.nextMove();
            const isP1Turn = nextMove > 0;
            const banked = board.lockedInDiff();

            for (let row = 0; row < 6; row++) {
                for (let col = 0; col < 6; col++) {
                    const isValid = col <= row;

                    // Plane 22: turn (set for all cells, valid or not, matching Python behavior)
                    if (isP1Turn) {
                        result[getIdx(22, row, col)] = 1;
                    }

                    // Plane 25: banked score (fill all cells)
                    result[getIdx(25, row, col)] = banked / 55.0;

                    if (!isValid) continue;

                    // Plane 21: valid board mask
                    result[getIdx(21, row, col)] = 1;

                    const val = board.at(row, col);

                    // Determine if this cell is safe (occupied + no empty neighbor)
                    let safe = false;
                    if (val !== 0) {
                        safe = true;
                        for (const nb of around(row, col, board.rows)) {
                            if (board.at(nb.row, nb.col) === 0) {
                                safe = false;
                                break;
                            }
                        }
                    }

                    if (val === 0) {
                        // Plane 20: empty spots
                        result[getIdx(20, row, col)] = 1;
                    } else if (safe) {
                        // Planes 23/24: safe cells (identity hidden from planes 0-19)
                        result[getIdx(val > 0 ? 23 : 24, row, col)] = 1;
                    } else if (val > 0) {
                        // Planes 0-9: P1 open pieces
                        result[getIdx(val - 1, row, col)] = 1;
                    } else {
                        // Planes 10-19: P2 open pieces
                        result[getIdx(10 + (Math.abs(val) - 1), row, col)] = 1;
                    }
                }
            }

            const inputTensor = new Tensor('float32', result, [1, 26, 6, 6]);
            return {input: inputTensor};
        },
        processOutput: cnnProcessOutput,
    }
};
