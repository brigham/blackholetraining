import { around, Board } from '@brigh-am/black-hole-board/game';

// A small rule-based opponent, ported from black-hole-go/cmd/strat_curve
// (phasebot.go). The rules come from the game-phase study in
// docs/strategy-compression-report.md (addenda E and F):
//
//   - early game (before SWITCH_PLY): take an empty corner; else complete the
//     ring around one of your own pieces so it can never touch the hole;
//   - midgame: fill the opponent's cheapest hole, the empty cell where the
//     hole would currently cost them least;
//   - endgame (ENDGAME_EMPTY or fewer empty cells): play exactly.
//
// Ties go to the cell with the fewest empty neighbours, then at random.
// Against perfect play it gives up about 2 points as Red and 3 as Blue.

const SWITCH_PLY = 10;
const ENDGAME_EMPTY = 4;

type Cell = [number, number];

function cells(board: Board): Cell[] {
    const out: Cell[] = [];
    for (let row = 0; row < board.rows; row++) {
        for (let col = 0; col <= row; col++) out.push([row, col]);
    }
    return out;
}

function neighbours(board: Board, [row, col]: Cell): Cell[] {
    return [...around(row, col, board.rows)].map(c => [c.row, c.col]);
}

function emptyNeighbours(board: Board, cell: Cell): number {
    return neighbours(board, cell).filter(([r, c]) => board.at(r, c) === 0).length;
}

/** Red's margin if this empty cell ended up as the black hole right now. */
function holeScore(board: Board, cell: Cell): number {
    return -neighbours(board, cell).reduce((sum, [r, c]) => sum + board.at(r, c), 0);
}

function fewestEmptyNeighbours(board: Board, candidates: Cell[]): Cell[] {
    const counts = candidates.map(cell => emptyNeighbours(board, cell));
    const min = Math.min(...counts);
    return candidates.filter((_, i) => counts[i] === min);
}

function earlyMoves(board: Board, empty: Cell[]): Cell[] {
    const corners = empty.filter(cell => neighbours(board, cell).length === 2);
    if (corners.length > 0) return corners;
    const sign = Math.sign(board.nextMove());
    const seal = empty.filter(cell => neighbours(board, cell).some(([r, c]) =>
        board.at(r, c) * sign > 0 && emptyNeighbours(board, [r, c]) === 1));
    return fewestEmptyNeighbours(board, seal.length > 0 ? seal : empty);
}

function cheapestHoleMoves(board: Board, empty: Cell[]): Cell[] {
    const sign = Math.sign(board.nextMove());
    const scores = empty.map(cell => sign * holeScore(board, cell));
    const best = Math.min(...scores);
    return fewestEmptyNeighbours(board, empty.filter((_, i) => scores[i] === best));
}

function margin(board: Board): number {
    const { player1, player2 } = board.scores();
    return player1 - player2;
}

/** Exact minimax value (Red's margin); only used with a handful of empty cells. */
function exactValue(board: Board): number {
    if (board.isGameOver()) return margin(board);
    const values = cells(board)
        .filter(([r, c]) => board.at(r, c) === 0)
        .map(([r, c]) => exactValue(board.play(r, c)));
    return board.nextMove() > 0 ? Math.max(...values) : Math.min(...values);
}

function exactMoves(board: Board, empty: Cell[]): Cell[] {
    const sign = Math.sign(board.nextMove());
    const values = empty.map(([r, c]) => sign * exactValue(board.play(r, c)));
    const best = Math.max(...values);
    return empty.filter((_, i) => values[i] === best);
}

/** The moves the bot considers equally good in this position. */
export function phaseBotCandidates(board: Board): Cell[] {
    const empty = cells(board).filter(([r, c]) => board.at(r, c) === 0);
    if (empty.length <= ENDGAME_EMPTY) return exactMoves(board, empty);
    if (board.filled < SWITCH_PLY) return earlyMoves(board, empty);
    return cheapestHoleMoves(board, empty);
}

export function phaseBotMove(board: Board, random: () => number = Math.random): Cell | null {
    if (board.isGameOver()) return null;
    const candidates = phaseBotCandidates(board);
    return candidates[Math.floor(random() * candidates.length)];
}
