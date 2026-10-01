import assert from 'node:assert/strict';
import { test } from 'node:test';
import { around, Board } from '@brigh-am/black-hole-board/game';
import { phaseBotCandidates, phaseBotMove } from '../src/phaseBot.ts';

// Deterministic PRNG (mulberry32) so failures reproduce.
function rng(seed) {
    return () => {
        seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function empties(board) {
    const out = [];
    for (let row = 0; row < board.rows; row++) {
        for (let col = 0; col <= row; col++) if (board.at(row, col) === 0) out.push([row, col]);
    }
    return out;
}

function randomBoard(random, ply) {
    let board = new Board(6);
    while (board.filled < ply) {
        const moves = empties(board);
        board = board.play(...moves[Math.floor(random() * moves.length)]);
    }
    return board;
}

function exhaustive(board) {
    if (board.isGameOver()) {
        const { player1, player2 } = board.scores();
        return player1 - player2;
    }
    const values = empties(board).map(([r, c]) => exhaustive(board.play(r, c)));
    return board.nextMove() > 0 ? Math.max(...values) : Math.min(...values);
}

function holeScore(board, row, col) {
    let sum = 0;
    for (const cell of around(row, col, board.rows)) sum -= board.at(cell.row, cell.col);
    return sum;
}

test('opens in a corner', () => {
    for (const [r, c] of phaseBotCandidates(new Board(6))) {
        assert.equal([...around(r, c, 6)].length, 2);
    }
});

function emptyNeighbours(board, row, col) {
    return [...around(row, col, board.rows)].filter(cell => board.at(cell.row, cell.col) === 0).length;
}

test('Blue\'s midgame fills Red\'s cheapest hole', () => {
    const random = rng(1);
    for (let i = 0; i < 200; i++) {
        const board = randomBoard(random, 11 + 2 * Math.floor(random() * 3));
        const sign = Math.sign(board.nextMove());
        const best = Math.min(...empties(board).map(([r, c]) => sign * holeScore(board, r, c)));
        for (const [r, c] of phaseBotCandidates(board)) {
            assert.equal(sign * holeScore(board, r, c), best);
        }
    }
});

test('Red\'s midgame counts its own piece against each cell', () => {
    const random = rng(4);
    for (let i = 0; i < 200; i++) {
        const board = randomBoard(random, 6 + 2 * Math.floor(random() * 6));
        const piece = board.nextMove();
        const cost = ([r, c]) => holeScore(board, r, c) + piece * emptyNeighbours(board, r, c);
        const best = Math.min(...empties(board).map(cost));
        for (const cell of phaseBotCandidates(board)) assert.equal(cost(cell), best);
    }
});

test('endgame moves are exact', () => {
    const random = rng(2);
    for (let i = 0; i < 100; i++) {
        const board = randomBoard(random, 17 + Math.floor(random() * 3));
        const value = exhaustive(board);
        for (const [r, c] of phaseBotCandidates(board)) {
            assert.equal(exhaustive(board.play(r, c)), value);
        }
    }
});

test('plays complete legal games against itself', () => {
    const random = rng(3);
    for (let i = 0; i < 20; i++) {
        let board = new Board(6);
        while (!board.isGameOver()) board = board.play(...phaseBotMove(board, random));
        assert.equal(phaseBotMove(board, random), null);
    }
});
