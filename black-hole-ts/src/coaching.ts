import {Board} from '@brigh-am/black-hole-board/game';
import {diagnoseMistake} from './coachingAnalysis.ts';
import type {CoachDiagnosis} from './coachingAnalysis.ts';
import * as features from './features.ts';

export type CoachingPlayer = 1 | 2;
/** Exact final margin, always from Blue / player one's perspective. */
export type CoachingMove = {row: number; col: number; score: number};
export type CoachingMoment = {
    board: Board;
    moveNumber: number;
    player: CoachingPlayer;
    played: CoachingMove;
    best: CoachingMove;
    moves: CoachingMove[];
    loss: number;
    explanation: string;
    diagnosis?: CoachDiagnosis;
};
export type CoachingReview = {kind: 'improvement' | 'best-play'; moment: CoachingMoment};

type Options = {signal?: AbortSignal; onProgress?: (done: number, total: number) => void};
const perspective = (score: number, player: CoachingPlayer) => player === 1 ? score : -score;
const keyOf = ({row, col}: {row: number; col: number}) => `${row}-${col}`;

export function describeOutcome(score: number, player: CoachingPlayer): string {
    const margin = perspective(score, player);
    return margin === 0 ? 'draw' : `${margin > 0 ? 'win' : 'lose'} by ${Math.abs(margin)}`;
}

function checkAbort(signal?: AbortSignal) {
    if (signal?.aborted) throw new DOMException('Review cancelled', 'AbortError');
}

function legalKeys(board: Board): Set<string> {
    const keys = new Set<string>();
    for (let row = 0; row < board.rows; row++) {
        for (let col = 0; col <= row; col++) if (board.at(row, col) === 0) keys.add(`${row}-${col}`);
    }
    return keys;
}

export function verifiedCoachingMoves(board: Board, supplied: CoachingMove[]): CoachingMove[] | null {
    const legal = legalKeys(board);
    if (!Array.isArray(supplied) || supplied.length !== legal.size) return null;
    const moves: CoachingMove[] = [];
    for (const move of supplied) {
        if (!move || !Number.isInteger(move.row) || !Number.isInteger(move.col) || !Number.isFinite(move.score) || !legal.delete(keyOf(move))) return null;
        moves.push({...move});
    }
    return legal.size === 0 ? moves : null;
}

function explanation(moment: Omit<CoachingMoment, 'explanation'>): string {
    const {player, played, best, loss, board} = moment;
    const name = player === 1 ? 'Blue' : 'Orange';
    const playedOutcome = describeOutcome(played.score, player);
    if (loss === 0) return `${name}'s placement is a best move: ${playedOutcome} with perfect play from here. Every legal alternative was checked.`;
    let secured = 0;
    const alternative = board.play(best.row, best.col);
    for (let row = 0; row < board.rows; row++) {
        for (let col = 0; col <= row; col++) {
            const value = alternative.at(row, col);
            if ((player === 1 ? value > 0 : value < 0) && alternative.isSafe(row, col) && !board.isSafe(row, col)) secured += Math.abs(value);
        }
    }
    const safety = secured > 0 ? ` That alternative immediately secures ${secured} of ${name}'s points.` : '';
    return `With perfect play, ${name} would ${playedOutcome} after the recorded move. Playing in row ${best.row + 1}, space ${best.col + 1} instead would ${describeOutcome(best.score, player)}.${safety}`;
}

/** Build a decision only after every legal alternative has an exact score. */
export function coachingMoment(board: Board, row: number, col: number, supplied: CoachingMove[]): CoachingMoment | null {
    const moves = verifiedCoachingMoves(board, supplied);
    const played = moves?.find(move => move.row === row && move.col === col);
    if (!moves || !played) return null;
    const player: CoachingPlayer = board.nextMove() > 0 ? 1 : 2;
    const best = moves.reduce((best, move) => perspective(move.score, player) > perspective(best.score, player) ? move : best, played);
    const loss = Math.max(0, perspective(best.score - played.score, player));
    const diagnosis = features.COACH ? diagnoseMistake(board, played, best, loss) : undefined;
    const base = { board, moveNumber: board.filled + 1, player, played, best, moves, loss, diagnosis };
    return { ...base, explanation: explanation(base) };
}

/** Inspect only human decisions with at most six empty spaces, using exact scores. */
export async function analyzeCoaching(
    finalBoard: Board,
    players: readonly CoachingPlayer[],
    evaluate: (board: Board) => Promise<CoachingMove[]>,
    options: Options = {},
): Promise<CoachingReview | null> {
    checkAbort(options.signal);
    if (![5, 6].includes(finalBoard.rows) || !finalBoard.isGameOver() || finalBoard.filled !== finalBoard.cellCount - 1 || players.length === 0) return null;

    const candidates: {board: Board; row: number; col: number; player: CoachingPlayer}[] = [];
    let position = finalBoard;
    // Validate the complete numbered sequence while reconstructing it. An
    // inconsistent saved position must never produce a confident review.
    while (position.filled > 0) {
        const before = position.undoMove();
        if (before.filled !== position.filled - 1) return null;
        const value = before.nextMove();
        const player: CoachingPlayer = value > 0 ? 1 : 2;
        let changed: {row: number; col: number} | null = null;
        for (let row = 0; row < position.rows; row++) {
            for (let col = 0; col <= row; col++) {
                if (position.at(row, col) !== before.at(row, col)) {
                    if (changed || before.at(row, col) !== 0 || position.at(row, col) !== value) return null;
                    changed = {row, col};
                }
            }
        }
        if (!changed) return null;
        if (before.cellCount - before.filled <= 6 && players.includes(player)) candidates.push({board: before, ...changed, player});
        position = before;
    }
    if (legalKeys(position).size !== position.cellCount || candidates.length === 0) return null;
    candidates.reverse();
    options.onProgress?.(0, candidates.length);
    let chosen: CoachingMoment | null = null;
    for (let index = 0; index < candidates.length; index++) {
        checkAbort(options.signal);
        const candidate = candidates[index];
        const moves = verifiedCoachingMoves(candidate.board, await evaluate(candidate.board));
        checkAbort(options.signal);
        if (!moves) return null;
        const moment = coachingMoment(candidate.board, candidate.row, candidate.col, moves)!;
        const {loss, best} = moment;
        if (!chosen || loss > chosen.loss || (loss === 0 && chosen.loss === 0 && perspective(best.score, candidate.player) > perspective(chosen.best.score, chosen.player))) chosen = moment;
        options.onProgress?.(index + 1, candidates.length);
    }
    checkAbort(options.signal);
    return chosen ? {kind: chosen.loss > 0 ? 'improvement' : 'best-play', moment: chosen} : null;
}
