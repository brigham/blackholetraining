import ort from "onnxruntime-web";
import { Board } from "./black_hole_game";

// Use a module-level variable to hold the promise.
// This ensures the loading process is only ever started once.
let sessionPromise: Promise<ort.InferenceSession> | null = null;

const MODEL_PATH = './maskable_ppo_black_hole_model_v12.ort';

/**
 * Loads the ONNX session. Implemented as a singleton to ensure the model
 * is only loaded once during the application's lifecycle.
 * @returns A promise that resolves to the InferenceSession.
 */
export function getModelSession(): Promise<ort.InferenceSession> {
    if (!sessionPromise) {
        sessionPromise = ort.InferenceSession.create(MODEL_PATH, {
            executionProviders: ['cpu']
        });
    }
    return sessionPromise;
}

/**
 * Runs inference on the provided board state to determine the best move.
 * @param board The current game board.
 * @returns A promise that resolves to the chosen cell [row, col] or null if no move is possible.
 */
export async function runInference(board: Board): Promise<[number, number] | null> {
    const session = await getModelSession();

    // 1. Prepare model input
    // The model expects the board state from the perspective of the current player.
    // The AI (player -1) needs to see the board from its perspective.
    const sign = board.nextMove();
    const values: number[] = [];
    for (let row = 0; row < 6; row++) {
        for (let col = 0; col <= row; col++) {
            values.push(sign * board.at(row, col));
        }
    }
    const inputTensor = new ort.Tensor('float32', Float32Array.from(values), [1, 21]);
    const feeds = { input: inputTensor };

    // 2. Run model
    const results = await session.run(feeds);
    const outputData = results.output.data as Float32Array;

    // 3. Process model output to find the best valid move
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
