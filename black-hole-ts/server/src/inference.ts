import {readFile} from "node:fs/promises";
import * as ort from "onnxruntime-node";
import {Board, around} from "./black_hole_game";
import {type ModelArch, type ServerModel, modelPath} from "./models";

// Cache one session per model path (sessions are expensive to create).
const sessions = new Map<string, Promise<ort.InferenceSession>>();

function getSession(model: ServerModel): Promise<ort.InferenceSession> {
    const p = modelPath(model);
    let existing = sessions.get(p);
    if (!existing) {
        existing = readFile(p).then(buffer => ort.InferenceSession.create(buffer));
        sessions.set(p, existing);
        existing.catch(() => {
            if (sessions.get(p) === existing) {
                sessions.delete(p);
            }
        });
    }
    return existing;
}

interface ArchHandlers {
    prepareInput: (board: Board) => Record<string, ort.Tensor>;
    processOutput: (board: Board, results: ort.InferenceSession.OnnxValueMapType) => [number, number] | null;
}

// Argmax over valid (empty) cells of the flattened 6x6 output. Mirrors the
// client's cnnProcessOutput in src/modelService.ts.
function cnnProcessOutput(board: Board, results: ort.InferenceSession.OnnxValueMapType): [number, number] | null {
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

// Ported verbatim from src/modelService.ts ARCH_HANDLERS so server replay
// produces identical moves to the browser.
const ARCH_HANDLERS: Record<ModelArch, ArchHandlers> = {
    "ARCH_128_x_128": {
        prepareInput: (board: Board) => {
            const sign = board.nextMove();
            const values: number[] = [];
            for (let row = 0; row < 6; row++) {
                for (let col = 0; col <= row; col++) {
                    values.push(sign * board.at(row, col));
                }
            }
            const inputTensor = new ort.Tensor("float32", Float32Array.from(values), [1, 21]);
            return {input: inputTensor};
        },
        processOutput: (board: Board, results: ort.InferenceSession.OnnxValueMapType) => {
            const outputData = results.output.data as Float32Array;
            let bestMove: [number, number] | null = null;
            let maxLogit = -Infinity;
            let i = 0;
            for (let row = 0; row < 6; row++) {
                for (let col = 0; col <= row; col++) {
                    if (board.at(row, col) === 0 && outputData[i] > maxLogit) {
                        maxLogit = outputData[i];
                        bestMove = [row, col];
                    }
                    i++;
                }
            }
            return bestMove;
        },
    },
    "ARCH_CNN_23_6_6": {
        prepareInput: (board: Board) => {
            const result = new Float32Array(23 * 6 * 6);
            const p1Offset = 0;
            const p2Offset = 10;
            const emptyOffset = 20;
            const maskOffset = 21;
            const turnOffset = 22;

            const isP1Turn = board.nextMove() > 0;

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
                            result[getIdx(p1Offset + (val - 1), row, col)] = 1;
                        } else if (val < 0) {
                            result[getIdx(p2Offset + (Math.abs(val) - 1), row, col)] = 1;
                        }
                    }
                    if (isP1Turn) {
                        result[getIdx(turnOffset, row, col)] = 1;
                    }
                }
            }

            const inputTensor = new ort.Tensor("float32", result, [1, 23, 6, 6]);
            return {input: inputTensor};
        },
        processOutput: cnnProcessOutput,
    },
    "ARCH_CNN_26_6_6": {
        prepareInput: (board: Board) => {
            const result = new Float32Array(26 * 6 * 6);
            const getIdx = (p: number, r: number, c: number) => p * 36 + r * 6 + c;

            const isP1Turn = board.nextMove() > 0;
            const banked = board.lockedInDiff();

            for (let row = 0; row < 6; row++) {
                for (let col = 0; col < 6; col++) {
                    const isValid = col <= row;

                    if (isP1Turn) {
                        result[getIdx(22, row, col)] = 1;
                    }
                    result[getIdx(25, row, col)] = banked / 55.0;

                    if (!isValid) continue;

                    result[getIdx(21, row, col)] = 1;

                    const val = board.at(row, col);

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
                        result[getIdx(20, row, col)] = 1;
                    } else if (safe) {
                        result[getIdx(val > 0 ? 23 : 24, row, col)] = 1;
                    } else if (val > 0) {
                        result[getIdx(val - 1, row, col)] = 1;
                    } else {
                        result[getIdx(10 + (Math.abs(val) - 1), row, col)] = 1;
                    }
                }
            }

            const inputTensor = new ort.Tensor("float32", result, [1, 26, 6, 6]);
            return {input: inputTensor};
        },
        processOutput: cnnProcessOutput,
    },
};

/** Runs the model on the given board and returns its chosen [row, col]. */
export async function runInference(board: Board, model: ServerModel): Promise<[number, number] | null> {
    const handlers = ARCH_HANDLERS[model.arch];
    if (!handlers) {
        throw new Error(`No handlers for architecture: ${model.arch}`);
    }
    const session = await getSession(model);
    const feeds = handlers.prepareInput(board);
    const results = await session.run(feeds);
    return handlers.processOutput(board, results);
}
