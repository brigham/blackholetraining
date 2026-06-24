import { useEffect, useState } from "react";
import { Board } from "./black_hole_game";
import { getSolverMoveScores } from "./solverService";

export type Hint = "W" | "D" | "L";

// Hints require one perfect-play solve per empty cell, which is only tractable
// once the board has few enough empty cells. We gate on the remaining empty
// count (board-size-agnostic): it triggers in the late game on the 5-row board
// and only in the endgame on the (much larger) 6-row board.
//
// Measured cost of evaluating every move in WASM (cold TT), by empty cells:
// 13 -> ~4s (unusable), 11 -> ~150-250ms, 10 -> ~25ms, 9 -> ~6ms. 10 keeps the
// first hinted turn snappy even with a mobile slowdown; raise toward 11 to
// surface hints a move earlier at the cost of a brief stall.
export const HINT_MAX_EMPTY = 10;

/** Cell key matching BoardView's `${row}-${col}` convention. */
function cellKey(row: number, col: number): string {
    return `${row}-${col}`;
}

// Stable empty result so renders without hints don't churn referential identity.
const EMPTY_HINTS: Map<string, Hint> = new Map();

/**
 * Computes per-cell W/D/L hints for the side to move using the perfect solver.
 * Returns an empty map while disabled, before the fill threshold, or while a
 * computation for the current board is still in flight.
 */
export function useSolverHints(board: Board, enabled: boolean): Map<string, Hint> {
    // Results are tagged with the board they were computed for, so stale hints
    // from a previous position are never shown.
    const [result, setResult] = useState<{ board: Board; hints: Map<string, Hint> } | null>(null);

    const active = enabled &&
        !board.isGameOver() &&
        board.cellCount - board.filled <= HINT_MAX_EMPTY;

    useEffect(() => {
        if (!active) {
            return;
        }

        let cancelled = false;

        // Positive scores favor player 1; flip to the perspective of the side
        // to move so that a positive outcome always means "good for me".
        const perspective = board.nextMove() > 0 ? 1 : -1;

        getSolverMoveScores(board)
            .then((moves) => {
                if (cancelled) return;
                const hints = new Map<string, Hint>();
                for (const { row, col, score } of moves) {
                    const outcome = score * perspective;
                    const hint: Hint = outcome > 0 ? "W" : outcome < 0 ? "L" : "D";
                    hints.set(cellKey(row, col), hint);
                }
                setResult({ board, hints });
            })
            .catch((err) => {
                if (!cancelled) {
                    console.error("Failed to compute solver hints:", err);
                }
            });

        return () => {
            cancelled = true;
        };
    }, [board, active]);

    return active && result?.board === board ? result.hints : EMPTY_HINTS;
}
