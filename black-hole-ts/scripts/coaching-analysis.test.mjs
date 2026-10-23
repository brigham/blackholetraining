import test from 'node:test';
import assert from 'node:assert/strict';
import { Board } from '@brigh-am/black-hole-board/game';
import {
    diagnoseMistake,
    evaluateThreats,
    piecesLockedIn,
    computeTerminalEnding,
} from '../src/coachingAnalysis.ts';

test('diagnoseMistake detects optimal moves', () => {
    const board = new Board(5);
    const played = { row: 0, col: 0, score: 1 };
    const best = { row: 0, col: 0, score: 1 };
    const diag = diagnoseMistake(board, played, best, 0);
    assert.equal(diag.theme, 'Optimal Play');
    assert.equal(diag.headline, 'Optimal choice');
});

test('diagnoseMistake detects endgame wrong hole selection', () => {
    // 5-row board has 15 cells. Game ends at 14 moves.
    // Fill 13 moves so 2 cells remain.
    let board = new Board(5);
    while (board.filled < 13) {
        // Find first empty cell
        let played = false;
        for (let r = 0; r < board.rows; r++) {
            for (let c = 0; c <= r; c++) {
                if (board.at(r, c) === 0) {
                    board = board.play(r, c);
                    played = true;
                    break;
                }
            }
            if (played) break;
        }
    }

    // Find the 2 remaining empty cells
    const empties = [];
    for (let r = 0; r < board.rows; r++) {
        for (let c = 0; c <= r; c++) {
            if (board.at(r, c) === 0) empties.push({ row: r, col: c });
        }
    }
    assert.equal(empties.length, 2);

    const played = { ...empties[0], score: -5 };
    const best = { ...empties[1], score: 3 };
    const diag = diagnoseMistake(board, played, best, 8);

    assert.equal(diag.theme, 'Wrong Hole Selection');
    assert.equal(diag.headline, 'Chose the deadlier black hole');
    assert.ok(diag.playedEnding);
    assert.ok(diag.bestEnding);
});

test('piecesLockedIn correctly detects newly safe pieces', () => {
    // Row 0 col 0 has 2 neighbors: (1, 0) and (1, 1).
    let board = new Board(5);
    board = board.play(1, 0); // Blue plays (1, 0) -> +1
    board = board.play(0, 0); // Orange plays (0, 0) -> -1
    // Now (0, 0) only has (1, 1) as open neighbor.
    // When Blue plays (1, 1), (0, 0) becomes safe!
    const locked = piecesLockedIn(board, 1, 1);
    const sealedPiece = locked.find(p => p.row === 0 && p.col === 0);
    assert.ok(sealedPiece);
    assert.equal(sealedPiece.value, -1);
});

test('evaluateThreats calculates net threat for empty cells', () => {
    let board = new Board(5);
    board = board.play(1, 0); // Blue (+1)
    const threats = evaluateThreats(board, 1);
    assert.ok(threats.length > 0);
    // (0, 0) touches (1, 0), so ownLoss is 1
    const threat00 = threats.find(t => t.row === 0 && t.col === 0);
    assert.ok(threat00);
    assert.equal(threat00.ownLoss, 1);
});
