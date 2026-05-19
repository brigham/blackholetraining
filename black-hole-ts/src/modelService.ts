import ort from "onnxruntime-web";
import {Board} from "./black_hole_game";

// Use local WASM files for PWA offline support. 
// Vite will serve these from the /onnx/ folder.
// Note: vite-plugin-static-copy preserves the directory structure when pulling from node_modules.
const base = import.meta.env.BASE_URL.endsWith('/') 
    ? import.meta.env.BASE_URL 
    : `${import.meta.env.BASE_URL}/`;
const wasmPath = `${base}onnx/node_modules/onnxruntime-web/dist/`;
ort.env.wasm.wasmPaths = wasmPath;

// Use a module-level variable to hold the promise.
// This ensures the loading process is only ever started once for the same model.
let sessionPromise: Promise<ort.InferenceSession> | null = null;
let currentModelPath: string | null = null;

export type ModelDifficulty = 'easy' | 'medium' | 'hard' | 'experimental';
export type ModelArch = 'ARCH_128_x_128' | 'ARCH_CNN_23_6_6';

export interface ModelDetails {
    path: string;
    name: string;
    difficulty: ModelDifficulty;
    arch: ModelArch;
}

export const MODELS: ModelDetails[] = [
    {
        "path": "./maskable_ppo_black_hole_model_v0.ort",
        "name": "v0",
        "difficulty": "easy",
        "arch": "ARCH_128_x_128"
    },
    {
        "path": "./maskable_ppo_black_hole_model_v12.ort",
        "name": "v12",
        "difficulty": "medium",
        "arch": "ARCH_128_x_128"
    },
    {
        "path": "./maskable_ppo_black_hole_model_v30.ort",
        "name": "v30",
        "difficulty": "hard",
        "arch": "ARCH_128_x_128"
    },
    {
        "path": "./maskable_ppo_2_black_hole_model.ort",
        "name": "gen2_v0",
        "difficulty": "experimental",
        "arch": "ARCH_CNN_23_6_6"
    }
];

/**
 * Loads the ONNX session. Implemented as a singleton per model path to ensure the model
 * is only loaded once during the application's lifecycle, unless the path changes.
 * @param modelPath The path to the model to load.
 * @returns A promise that resolves to the InferenceSession.
 */
export function getModelSession(modelPath: string): Promise<ort.InferenceSession> {
    if (sessionPromise && currentModelPath === modelPath) {
        return sessionPromise;
    }
    
    currentModelPath = modelPath;
    sessionPromise = ort.InferenceSession.create(modelPath, {
        executionProviders: ['cpu']
    });
    
    return sessionPromise;
}

/**
 * Runs inference on the provided board state to determine the best move.
 * @param board The current game board.
 * @param model The details of the model to use.
 * @returns A promise that resolves to the chosen cell [row, col] or null if no move is possible.
 */
export async function runInference(board: Board, model: ModelDetails): Promise<[number, number] | null> {
    const session = await getModelSession(model.path);

    const handlers = ARCH_HANDLERS[model.arch];
    if (!handlers) {
        throw new Error(`No handlers defined for architecture: ${model.arch}`);
    }

    // 1. Prepare model input
    const feeds = handlers.prepareInput(board);

    // 2. Run model
    const results = await session.run(feeds);

    // 3. Process model output to find the best valid move
    return handlers.processOutput(board, results);
}

interface ArchHandlers {
    prepareInput: (board: Board) => ort.InferenceSession.OnnxValueMapType;
    processOutput: (board: Board, results: ort.InferenceSession.ReturnType) => [number, number] | null;
}

const ARCH_HANDLERS: Record<ModelArch, ArchHandlers> = {
    'ARCH_128_x_128': {
        prepareInput: (board: Board) => {
            // The model expects the board state from the perspective of the current player.
            // The AI (player -1 or 1) needs to see the board from its perspective.
            const sign = board.nextMove();
            const values: number[] = [];
            for (let row = 0; row < 6; row++) {
                for (let col = 0; col <= row; col++) {
                    values.push(sign * board.at(row, col));
                }
            }
            const inputTensor = new ort.Tensor('float32', Float32Array.from(values), [1, 21]);
            return {input: inputTensor};
        },
        processOutput: (board: Board, results: ort.InferenceSession.ReturnType) => {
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
        prepareInput: (board: Board) => {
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

            const inputTensor = new ort.Tensor('float32', result, [1, 23, 6, 6]);
            return {input: inputTensor};
        },
        processOutput: (board: Board, results: ort.InferenceSession.ReturnType) => {
            const outputData = results.output.data as Float32Array;

            let bestMove: [number, number] | null = null;
            let maxLogit = -Infinity;
            
            for (let row = 0; row < 6; row++) {
                for (let col = 0; col <= row; col++) {
                    const i = row * 6 + col;
                    // The move is valid only if the cell is empty.
                    if (board.at(row, col) === 0 && outputData[i] > maxLogit) {
                        maxLogit = outputData[i];
                        bestMove = [row, col];
                    }
                }
            }

            return bestMove;
        }
    }
};
