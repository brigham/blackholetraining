import { Board } from '@brigh-am/black-hole-board/game';

export interface PuzzleMove {
    row: number;
    col: number;
    /** Exact final margin, positive for Red. */
    score: number;
}

export type PuzzleEvaluator = (board: Board) => Promise<PuzzleMove[]>;

// Opening choices, not complete winning strategies. Keep these settings small
// enough to solve exactly on a phone; every accepted position has a losing or
// drawing alternative, so the player always has a meaningful decision.
export const PUZZLE_LEVELS = [
    { remaining: 2, minWins: 2, maxWins: 2 },
    { remaining: 2, minWins: 1, maxWins: 1 },
    { remaining: 3, minWins: 2, maxWins: 3 },
    { remaining: 3, minWins: 1, maxWins: 1 },
    { remaining: 4, minWins: 2, maxWins: 3 },
    { remaining: 4, minWins: 1, maxWins: 1 },
    { remaining: 5, minWins: 2, maxWins: 3 },
    { remaining: 5, minWins: 1, maxWins: 1 },
    { remaining: 6, minWins: 2, maxWins: 3 },
    { remaining: 6, minWins: 1, maxWins: 1 },
] as const;

export interface Puzzle {
    board: Board;
    human: 1 | 2;
    winningChoices: number;
    /** Best attainable final margin for the human against perfect play. */
    bestMargin: number;
}

/** Grade the final margin against the original position, never an undone child. */
export function puzzleStars(margin: number, bestMargin: number): 0 | 1 | 2 | 3 {
    if (margin <= 0) return 0;
    if (margin >= bestMargin) return 3;
    return margin * 2 >= bestMargin ? 2 : 1;
}

export function playerSign(board: Board): 1 | -1 {
    return board.nextMove() > 0 ? 1 : -1;
}

/** Always optimize the exact score: never give up a win or draw. */
export function bestPuzzleMove(board: Board, moves: PuzzleMove[]): PuzzleMove {
    if (!moves.length) throw new Error('The solver returned no legal moves.');
    const sign = playerSign(board);
    return moves.reduce((best, move) => move.score * sign > best.score * sign ? move : best);
}

/** Reproducible legal positions, filtered using the existing exact Go solver. */
export async function generatePuzzle(
    level: number,
    variant: number,
    evaluate: PuzzleEvaluator,
    signal?: AbortSignal,
): Promise<Puzzle> {
    const settings = PUZZLE_LEVELS[level];
    if (!settings) throw new Error('Unknown puzzle level.');
    let seed = (0xB1AC + level * 7919 + variant * 104729) >>> 0;
    const random = () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 4294967296;
    };
    for (let attempt = 0; attempt < 400; attempt++) {
        signal?.throwIfAborted();
        let board = new Board(6);
        const available = Array.from({ length: board.cellCount }, (_, i) => i);
        while (board.cellCount - board.filled - 1 > settings.remaining) {
            const [cell] = available.splice(Math.floor(random() * available.length), 1);
            const row = Math.floor((Math.sqrt(8 * cell + 1) - 1) / 2);
            board = board.play(row, cell - row * (row + 1) / 2);
        }
        const moves = await evaluate(board);
        signal?.throwIfAborted();
        const winningChoices = moves.filter(move => move.score * playerSign(board) > 0).length;
        if (winningChoices >= settings.minWins && winningChoices <= settings.maxWins &&
            winningChoices < moves.length) {
            return {
                board, human: playerSign(board) === 1 ? 1 : 2, winningChoices,
                bestMargin: bestPuzzleMove(board, moves).score * playerSign(board),
            };
        }
    }
    throw new Error('Could not find a matching puzzle. Try another position.');
}
