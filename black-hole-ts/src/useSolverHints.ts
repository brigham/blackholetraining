import { useEffect, useState } from "react";
import { Board } from "./black_hole_game";
import { getBookMoveScores, getSolver6BookDepth, getSolverMoveScores } from "./solverService";
import type { BookDepth } from "./solverService";

export type HintResult = "W" | "D" | "L";

export interface Hint {
    /** Win / draw / loss for the side to move under perfect play. */
    result: HintResult;
    /** Perfect-play final margin from the mover's POV (positive = good for you). */
    value: number;
}

// Hints need the perfect-play score of every legal move. There are two ways to
// get them, and we prefer whichever applies:
//
//   1. The opening book: one cheap lookup per move (the move's score is the
//      child position's book score). This works for any position the book
//      covers, so hints can turn on early in the game — bounded only by how
//      deep the book reaches, not by solver cost.
//   2. A live solve per move: always correct but only tractable once few cells
//      remain. We gate it on the remaining empty count (below).
//
// We try the book first when it covers the position's children, and fall back
// to the live solver inside its empty-cell gate otherwise.
export const HINT_MAX_EMPTY = 3;

/** Cell key matching BoardView's `${row}-${col}` convention. */
function cellKey(row: number, col: number): string {
    return `${row}-${col}`;
}

// Stable empty result so renders without hints don't churn referential identity.
const EMPTY_HINTS: Map<string, Hint> = new Map();

/**
 * Computes per-cell W/D/L hints for the side to move, using the opening book
 * where it covers the position and the perfect solver otherwise. Returns an
 * empty map while disabled, before either source applies, or while a
 * computation for the current board is still in flight.
 */
export function useSolverHints(board: Board, enabled: boolean): Map<string, Hint> {
    // Results are tagged with the board they were computed for, so stale hints
    // from a previous position are never shown.
    const [result, setResult] = useState<{ board: Board; hints: Map<string, Hint> } | null>(null);

    // Ply range the 6-row opening book covers; loaded once, used to decide
    // whether book-backed hints apply. Null until loaded / when unavailable.
    const [bookDepth, setBookDepth] = useState<BookDepth | null>(null);
    useEffect(() => {
        if (board.rows !== 6) {
            return;
        }
        let cancelled = false;
        getSolver6BookDepth().then((depth) => {
            if (!cancelled) {
                setBookDepth(depth);
            }
        });
        return () => {
            cancelled = true;
        };
    }, [board.rows]);

    const maxEmpty = board.rows === 6 ? 15 : HINT_MAX_EMPTY;
    const liveOk = board.cellCount - board.filled <= maxEmpty;
    // Each book entry holds the per-move scores for its own position, so the
    // book covers this position's hints when its ply is within the book's range.
    const bookOk = bookDepth !== null &&
        board.filled >= bookDepth.minPly &&
        board.filled <= bookDepth.maxPly;

    const active = enabled && !board.isGameOver() && (liveOk || bookOk);

    useEffect(() => {
        if (!active) {
            return;
        }

        let cancelled = false;
        // Tracks an in-flight live (minmax) search so we can log when it
        // finishes or is cancelled — book lookups are cheap and not logged.
        let minmaxSearch: { startMs: number } | null = null;

        // Positive scores favor player 1; flip to the perspective of the side
        // to move so that a positive outcome always means "good for me".
        const perspective = board.nextMove() > 0 ? 1 : -1;

        // Prefer the book (cheap, works early); fall back to a live solve when
        // the book can't resolve every move and we're inside the live gate.
        const computeScores = async () => {
            if (bookOk) {
                const fromBook = await getBookMoveScores(board);
                if (fromBook) {
                    return fromBook;
                }
            }
            if (!liveOk) {
                return null;
            }
            console.info("Hint: minmax search started", {
                filled: board.filled,
                empty: board.cellCount - board.filled,
                nextMove: board.nextMove(),
                bookOk,
            });
            minmaxSearch = { startMs: performance.now() };
            return getSolverMoveScores(board);
        };

        computeScores()
            .then((moves) => {
                if (minmaxSearch) {
                    const elapsedMs = Math.round(performance.now() - minmaxSearch.startMs);
                    console.info(
                        cancelled
                            ? "Hint: minmax search cancelled"
                            : "Hint: minmax search finished",
                        { filled: board.filled, elapsedMs },
                    );
                }
                if (cancelled || moves === null) return;
                const hints = new Map<string, Hint>();
                for (const { row, col, score } of moves) {
                    const value = score * perspective;
                    const result: HintResult = value > 0 ? "W" : value < 0 ? "L" : "D";
                    hints.set(cellKey(row, col), { result, value });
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
    }, [board, active, bookOk, liveOk]);

    return active && result?.board === board ? result.hints : EMPTY_HINTS;
}
