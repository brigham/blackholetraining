import { Board, around } from '@brigh-am/black-hole-board/game';
import type { CoachingMove, CoachingPlayer } from './coaching';

export type CoachTheme =
    | 'Wrong Hole Selection'
    | 'Gifted Immunity'
    | 'Missed Lock-in'
    | 'Missed Disarm'
    | 'Fed the Hole'
    | 'Destroyed Friendly Hole'
    | 'Overexposed High Piece'
    | 'Suboptimal Placement'
    | 'Optimal Play';

export interface PieceDetail {
    row: number;
    col: number;
    value: number;
}

export interface ThreatCellDetails {
    row: number;
    col: number;
    ownLoss: number;
    oppLoss: number;
    netThreat: number;
}

export interface EndingOutcome {
    holeRow: number;
    holeCol: number;
    swallowedBlue: PieceDetail[];
    swallowedOrange: PieceDetail[];
    blueLost: number;
    orangeLost: number;
}

export interface CoachDiagnosis {
    player: CoachingPlayer;
    played: CoachingMove;
    best: CoachingMove;
    loss: number;
    theme: CoachTheme;
    headline: string;
    weaknessSummary: string;
    alternativeSummary: string;
    threat?: ThreatCellDetails;
    giftedImmunity?: PieceDetail[];
    securedByBest?: PieceDetail[];
    playedEnding?: EndingOutcome;
    bestEnding?: EndingOutcome;
}

export function evaluateThreats(board: Board, player: CoachingPlayer): ThreatCellDetails[] {
    const threats: ThreatCellDetails[] = [];
    for (let r = 0; r < board.rows; r++) {
        for (let c = 0; c <= r; c++) {
            if (board.at(r, c) !== 0) continue;
            let ownLoss = 0;
            let oppLoss = 0;
            for (const n of around(r, c, board.rows)) {
                const val = board.at(n.row, n.col);
                if (val === 0) continue;
                if ((player === 1 && val > 0) || (player === 2 && val < 0)) {
                    ownLoss += Math.abs(val);
                } else {
                    oppLoss += Math.abs(val);
                }
            }
            threats.push({
                row: r,
                col: c,
                ownLoss,
                oppLoss,
                netThreat: ownLoss - oppLoss,
            });
        }
    }
    return threats;
}

export function piecesLockedIn(board: Board, row: number, col: number): PieceDetail[] {
    const after = board.play(row, col);
    const locked: PieceDetail[] = [];
    for (let r = 0; r < board.rows; r++) {
        for (let c = 0; c <= r; c++) {
            const val = after.at(r, c);
            if (val !== 0 && after.isSafe(r, c) && (r === row && c === col ? true : !board.isSafe(r, c))) {
                locked.push({ row: r, col: c, value: val });
            }
        }
    }
    return locked;
}

export function computeTerminalEnding(board: Board): EndingOutcome | null {
    if (!board.isGameOver()) return null;
    let holeRow = -1;
    let holeCol = -1;
    for (let r = 0; r < board.rows; r++) {
        for (let c = 0; c <= r; c++) {
            if (board.at(r, c) === 0) {
                holeRow = r;
                holeCol = c;
                break;
            }
        }
        if (holeRow !== -1) break;
    }
    if (holeRow === -1) return null;

    const swallowedBlue: PieceDetail[] = [];
    const swallowedOrange: PieceDetail[] = [];
    let blueLost = 0;
    let orangeLost = 0;

    for (const n of around(holeRow, holeCol, board.rows)) {
        const val = board.at(n.row, n.col);
        if (val > 0) {
            swallowedBlue.push({ row: n.row, col: n.col, value: val });
            blueLost += val;
        } else if (val < 0) {
            swallowedOrange.push({ row: n.row, col: n.col, value: val });
            orangeLost += Math.abs(val);
        }
    }

    return {
        holeRow,
        holeCol,
        swallowedBlue,
        swallowedOrange,
        blueLost,
        orangeLost,
    };
}

export function diagnoseMistake(
    board: Board,
    played: CoachingMove,
    best: CoachingMove,
    loss: number,
    playedEnding?: EndingOutcome,
    bestEnding?: EndingOutcome,
): CoachDiagnosis {
    const player: CoachingPlayer = board.nextMove() > 0 ? 1 : 2;
    const playerName = player === 1 ? 'Blue' : 'Orange';
    const oppName = player === 1 ? 'Orange' : 'Blue';

    const diag: CoachDiagnosis = {
        player,
        played,
        best,
        loss,
        theme: 'Suboptimal Placement',
        headline: 'Suboptimal move',
        weaknessSummary: '',
        alternativeSummary: '',
        playedEnding,
        bestEnding,
    };

    if (loss === 0 || (played.row === best.row && played.col === best.col)) {
        diag.theme = 'Optimal Play';
        diag.headline = 'Optimal choice';
        diag.weaknessSummary = `${playerName} made a verified best move.`;
        diag.alternativeSummary = 'Maintains the strongest theoretical outcome.';
        return diag;
    }

    // 1. Endgame with 2 empty spaces remaining
    const emptySpaces: { row: number; col: number }[] = [];
    for (let r = 0; r < board.rows; r++) {
        for (let c = 0; c <= r; c++) {
            if (board.at(r, c) === 0) emptySpaces.push({ row: r, col: c });
        }
    }

    if (emptySpaces.length === 2) {
        diag.theme = 'Wrong Hole Selection';
        diag.headline = 'Chose the deadlier black hole';

        const playedAfter = board.play(played.row, played.col);
        const bestAfter = board.play(best.row, best.col);
        const pEnding = computeTerminalEnding(playedAfter);
        const bEnding = computeTerminalEnding(bestAfter);
        diag.playedEnding = pEnding ?? undefined;
        diag.bestEnding = bEnding ?? undefined;

        const otherPlayed = emptySpaces.find(s => s.row !== played.row || s.col !== played.col)!;
        const otherBest = emptySpaces.find(s => s.row !== best.row || s.col !== best.col)!;

        diag.weaknessSummary = `Placing in row ${played.row + 1}, space ${played.col + 1} forces row ${otherPlayed.row + 1}, space ${otherPlayed.col + 1} to become the black hole.`;
        diag.alternativeSummary = `Placing in row ${best.row + 1}, space ${best.col + 1} would have forced row ${otherBest.row + 1}, space ${otherBest.col + 1} as the hole instead.`;
        return diag;
    }

    // 2. Gifted Immunity: Did played move make opponent pieces safe?
    const playedLocked = piecesLockedIn(board, played.row, played.col);
    const oppLocked = playedLocked.filter(p => (player === 1 ? p.value < 0 : p.value > 0));
    diag.giftedImmunity = oppLocked;

    // Secured by Best: Did best move make own pieces safe?
    const bestLocked = piecesLockedIn(board, best.row, best.col);
    const ownSecuredByBest = bestLocked.filter(p => (player === 1 ? p.value > 0 : p.value < 0));
    diag.securedByBest = ownSecuredByBest;

    // Calculate threats
    const threats = evaluateThreats(board, player);
    let worstThreat: ThreatCellDetails | undefined;
    for (const t of threats) {
        if (!worstThreat || t.netThreat > worstThreat.netThreat) {
            worstThreat = t;
        }
    }
    diag.threat = worstThreat;

    // Theme: Gifted Immunity
    if (oppLocked.length > 0) {
        const highestOpp = Math.max(...oppLocked.map(p => Math.abs(p.value)));
        if (highestOpp >= 4) {
            diag.theme = 'Gifted Immunity';
            diag.headline = `Shielded ${oppName}’s ${highestOpp}`;
            diag.weaknessSummary = `Surrounded ${oppName}’s ${highestOpp}, making it permanently safe from the black hole.`;
            if (ownSecuredByBest.length > 0) {
                diag.alternativeSummary = `Row ${best.row + 1}, space ${best.col + 1} keeps ${oppName}’s piece vulnerable while securing your own points.`;
            } else {
                diag.alternativeSummary = `Row ${best.row + 1}, space ${best.col + 1} leaves ${oppName}’s ${highestOpp} vulnerable to being swallowed.`;
            }
            return diag;
        }
    }

    // Theme: Missed Lock-in
    if (ownSecuredByBest.length > 0) {
        const highestOwn = Math.max(...ownSecuredByBest.map(p => Math.abs(p.value)));
        if (highestOwn >= 4) {
            diag.theme = 'Missed Lock-in';
            diag.headline = `Missed securing your ${highestOwn}`;
            diag.weaknessSummary = `Left your ${highestOwn} with open neighbors, leaving it vulnerable to being sucked into the hole.`;
            diag.alternativeSummary = `Playing row ${best.row + 1}, space ${best.col + 1} immediately secures your ${highestOwn} forever.`;
            return diag;
        }
    }

    // Theme: Missed Disarm
    if (worstThreat && best.row === worstThreat.row && best.col === worstThreat.col && worstThreat.netThreat >= 5) {
        diag.theme = 'Missed Disarm';
        diag.headline = `Failed to disarm the trap at row ${worstThreat.row + 1}, space ${worstThreat.col + 1}`;
        diag.weaknessSummary = `Leaving row ${worstThreat.row + 1}, space ${worstThreat.col + 1} open threatens ${worstThreat.ownLoss} of your points while only threatening ${worstThreat.oppLoss} of ${oppName}’s.`;
        diag.alternativeSummary = `Row ${best.row + 1}, space ${best.col + 1} occupies the danger zone directly, disarming ${oppName}’s target hole.`;
        return diag;
    }

    // Theme: Fed the Hole
    if (worstThreat && worstThreat.netThreat >= 4) {
        const isNeighbor = [...around(worstThreat.row, worstThreat.col, board.rows)].some(
            n => n.row === played.row && n.col === played.col,
        );
        const currPieceVal = Math.abs(board.nextMove());
        if (isNeighbor && currPieceVal >= 5) {
            diag.theme = 'Fed the Hole';
            diag.headline = `Fed your ${currPieceVal} into the sinkhole at (${worstThreat.row + 1}, ${worstThreat.col + 1})`;
            diag.weaknessSummary = `Placing your ${currPieceVal} next to row ${worstThreat.row + 1}, space ${worstThreat.col + 1} increases ${oppName}’s incentive to leave it as the black hole.`;
            diag.alternativeSummary = `Row ${best.row + 1}, space ${best.col + 1} steers your high piece away from the danger zone.`;
            return diag;
        }
    }

    // Theme: Destroyed Friendly Hole
    for (const t of threats) {
        if (t.row === played.row && t.col === played.col && t.oppLoss - t.ownLoss >= 6) {
            diag.theme = 'Destroyed Friendly Hole';
            diag.headline = 'Filled your best potential black hole';
            diag.weaknessSummary = `Row ${played.row + 1}, space ${played.col + 1} was poised to swallow ${t.oppLoss} points from ${oppName}. Filling it relieved ${oppName} of that pressure.`;
            diag.alternativeSummary = `Row ${best.row + 1}, space ${best.col + 1} would have kept that winning threat alive.`;
            return diag;
        }
    }

    // Theme: Overexposed High Piece
    const currPieceVal = Math.abs(board.nextMove());
    const neighborList = [...around(played.row, played.col, board.rows)];
    const openNeighbors = neighborList.filter(n => board.at(n.row, n.col) === 0).length;
    if (neighborList.length >= 5 && openNeighbors >= 4 && currPieceVal >= 5) {
        diag.theme = 'Overexposed High Piece';
        diag.headline = 'Overexposed high piece in the center';
        diag.weaknessSummary = `Placing your ${currPieceVal} in row ${played.row + 1}, space ${played.col + 1} leaves it surrounded by ${openNeighbors} open spaces, vulnerable from multiple angles.`;
        diag.alternativeSummary = `Row ${best.row + 1}, space ${best.col + 1} provides stronger defensive coverage.`;
        return diag;
    }

    // Default Fallback: the solver proves the loss, but none of the one-move
    // patterns above explains it. Say so rather than inventing a reason.
    const points = `${loss} ${loss === 1 ? 'point' : 'points'}`;
    diag.theme = 'Suboptimal Placement';
    diag.headline = `Gave up ${points} of final margin`;
    diag.weaknessSummary = `With perfect play, row ${played.row + 1}, space ${played.col + 1} costs ${points}. The cause is deeper than the one-move patterns the coach can name.`;
    diag.alternativeSummary = `Row ${best.row + 1}, space ${best.col + 1} keeps those ${points}. Step through an example ending from each move to see where they go.`;
    return diag;
}
