// TEMPORARY (early-ply book bridge).
//
// The opening book currently covers only positions at exactly `maxPly` plies
// (minPly == maxPly == 4 in books/solver6). For plies below that, the AI used
// to play random moves. This module bridges the gap by treating each ply-`maxPly`
// book entry as an exact minimax leaf and backing those scores up a shallow
// search, so early moves are chosen by perfect play wherever the book fully
// covers a move's frontier.
//
// This is a stopgap until the early plies are added to the book (expected
// 2026-06-25). REMOVE this entire file and its single call site in
// ModelLoader.chooseAIMove (search "early-ply book bridge") once the book covers
// plies below maxPly — at that point the normal getBookMoveResult path handles
// these positions directly.

import { Board } from "./black_hole_game";
import { getBookMoveResult } from "./solverService";
import type { SolverMoveResult } from "./solverService";

/** All empty cells on the board, as [row, col] pairs. */
function legalMoves(board: Board): [number, number][] {
    const moves: [number, number][] = [];
    for (let row = 0; row < board.rows; row++) {
        for (let col = 0; col <= row; col++) {
            if (board.at(row, col) === 0) {
                moves.push([row, col]);
            }
        }
    }
    return moves;
}

// Memoizes book lookups within a single decision so shared transpositions
// (different move orders reaching the same position) aren't re-fetched.
type LeafCache = Map<string, Promise<number | null>>;

function boardKey(board: Board): string {
    const vals: number[] = [];
    for (let row = 0; row < board.rows; row++) {
        for (let col = 0; col <= row; col++) {
            vals.push(board.at(row, col));
        }
    }
    return vals.join(",");
}

/** Perfect-play score (P1-positive) of a ply-`maxPly` position, or null on a book miss. */
async function leafScore(board: Board, cache: LeafCache): Promise<number | null> {
    const key = boardKey(board);
    const cached = cache.get(key);
    if (cached) {
        return cached;
    }
    const promise = getBookMoveResult(board).then((r) =>
        r && r.source === "book" && r.score !== undefined ? r.score : null,
    );
    cache.set(key, promise);
    return promise;
}

// Exact minimax value of `board`, scoring leaves at ply `maxPly` from the book.
// Returns null if ANY position in the subtree is missing from the book: an
// unresolved descendant makes the node's value a bound rather than an exact
// number, which can't safely drive a min/max choice. This "all or nothing" rule
// is why coverage is reliable one ply from the frontier and collapses as the
// move moves further from it.
async function exactValue(board: Board, maxPly: number, cache: LeafCache): Promise<number | null> {
    if (board.filled >= maxPly) {
        return leafScore(board, cache);
    }
    const maximizing = board.nextMove() > 0;
    let best: number | null = null;
    for (const [row, col] of legalMoves(board)) {
        const value = await exactValue(board.play(row, col), maxPly, cache);
        if (value === null) {
            return null; // unresolved subtree ⇒ this node is unresolved
        }
        if (best === null || (maximizing ? value > best : value < best)) {
            best = value;
        }
    }
    return best;
}

/**
 * Chooses the perfect-play move for a position below `maxPly` by backing up
 * book scores. Returns null when no move can be fully resolved from the book
 * (caller should fall back to its existing behaviour, e.g. a random move) or
 * when the position is already at/after `maxPly` (handled by the normal book
 * path).
 */
export async function getBookBackedMoveResult(
    board: Board,
    maxPly: number,
): Promise<SolverMoveResult | null> {
    if (board.filled >= maxPly || board.isGameOver()) {
        return null;
    }
    const cache: LeafCache = new Map();
    const maximizing = board.nextMove() > 0;
    let bestScore: number | null = null;
    const bestMoves: [number, number][] = [];
    for (const [row, col] of legalMoves(board)) {
        const value = await exactValue(board.play(row, col), maxPly, cache);
        if (value === null) {
            continue; // this move's frontier isn't fully covered; skip it
        }
        if (bestScore === null || (maximizing ? value > bestScore : value < bestScore)) {
            bestScore = value;
            bestMoves.length = 0;
            bestMoves.push([row, col]);
        } else if (value === bestScore) {
            bestMoves.push([row, col]);
        }
    }
    if (bestMoves.length === 0 || bestScore === null) return null;
    const move = bestMoves[Math.floor(Math.random() * bestMoves.length)];
    return { move, source: "minmax", score: bestScore };
}
