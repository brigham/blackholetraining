import {Board} from "./black_hole_game";

/** Bump when the GameRecord shape changes so the server can branch on it. */
export const TELEMETRY_SCHEMA_VERSION = 3;

/** Injected at build time via Vite `define` (see vite.config.ts). */
declare const __APP_VERSION__: string;
const APP_VERSION = typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "dev";

/**
 * A reproducible record of a single game. Because the model is deterministic
 * (argmax, no sampling) and the board always starts empty, this is enough to
 * replay the game exactly on the server — no seeds required.
 */
export interface GameRecord {
    schemaVersion: number;
    boardRows: number;
    sparseScoring: boolean;
    modelId: string;
    /** Legacy/display-compatible field retained during telemetry transition. */
    modelName: string;
    /** Which player (1 or 2) the model controlled. */
    modelPlayer: 1 | 2;
    /** Moves in play order as [row, col]. */
    moves: [number, number][];
    scores: { player1: number; player2: number };
    /** Aids the human used (hint, answer-key, math-helper, ...); empty means unassisted. Added in schema 3. */
    assists: string[];
    appVersion: string;
    clientTs: string;
}

/**
 * Reconstructs the move order from a finished (or in-progress) board.
 *
 * Each cell holds its move number: +k is player 1's k-th move and -k is player
 * 2's k-th move. Play order interleaves by magnitude (P1 first at each
 * magnitude): +1, -1, +2, -2, ... So sorting filled cells by
 * (abs(value), positive-before-negative) yields the exact sequence.
 */
export function movesFromBoard(board: Board): [number, number][] {
    const filled: { value: number; row: number; col: number }[] = [];
    for (let row = 0; row < board.rows; row++) {
        for (let col = 0; col <= row; col++) {
            const value = board.at(row, col);
            if (value !== 0) {
                filled.push({value, row, col});
            }
        }
    }
    filled.sort((a, b) => {
        const magDiff = Math.abs(a.value) - Math.abs(b.value);
        if (magDiff !== 0) return magDiff;
        // Same magnitude: player 1 (positive) moves before player 2 (negative).
        return b.value - a.value;
    });
    return filled.map(({row, col}) => [row, col]);
}

/**
 * Builds a GameRecord for a finished game. Caller is responsible for deciding
 * whether the game qualifies (human beat the model).
 */
export function buildGameRecord(
    board: Board,
    modelId: string,
    modelName: string,
    modelPlayer: 1 | 2,
    assists: readonly string[] = []
): GameRecord {
    return {
        schemaVersion: TELEMETRY_SCHEMA_VERSION,
        boardRows: board.rows,
        sparseScoring: board.sparseScoring,
        modelId,
        modelName,
        modelPlayer,
        moves: movesFromBoard(board),
        scores: board.scores(),
        assists: [...assists],
        appVersion: APP_VERSION,
        clientTs: new Date().toISOString(),
    };
}

/**
 * Fire-and-forget submission of a loss record to the verification service.
 * No-op if VITE_TELEMETRY_URL is not configured. Never throws — telemetry must
 * not affect gameplay.
 */
export function submitLoss(record: GameRecord): void {
    const url = import.meta.env.VITE_TELEMETRY_URL;
    if (!url) {
        return;
    }
    try {
        void fetch(url, {
            method: "POST",
            headers: {"Content-Type": "application/json"},
            body: JSON.stringify(record),
            keepalive: true,
        }).catch(() => {
            // Swallow network errors; telemetry is best-effort.
        });
    } catch {
        // Swallow synchronous errors (e.g. malformed URL).
    }
}
