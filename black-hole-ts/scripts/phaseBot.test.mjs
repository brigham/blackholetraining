import assert from 'node:assert/strict';
import { test } from 'node:test';
import { around, Board } from '@brigh-am/black-hole-board/game';
import { phaseBotCandidates, phaseBotMove, getAllStepCosts } from '../src/phaseBot.ts';

// Deterministic PRNG (mulberry32) so failures reproduce.
function rng(seed) {
    return () => {
        seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function idx(row, col) {
    return (row * (row + 1)) / 2 + col;
}

function coord(i) {
    const r = Math.floor((Math.sqrt(8 * i + 1) - 1) / 2);
    const c = i - (r * (r + 1)) / 2;
    return [r, c];
}

function empties(board) {
    const out = [];
    for (let row = 0; row < board.rows; row++) {
        for (let col = 0; col <= row; col++) {
            if (board.at(row, col) === 0) out.push([row, col]);
        }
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

test('opens in a corner', () => {
    const candidates = phaseBotCandidates(new Board(6));
    assert.equal(candidates.length, 3);
    for (const [r, c] of candidates) {
        assert.equal([...around(r, c, 6)].length, 2);
    }
});

test('prefers regionally favorable corner at ply 1', () => {
    // Red plays +1 at cell 1 (row 1, col 0), close to corner 0
    let b = new Board(6);
    b = b.play(1, 0);
    const candidates = phaseBotCandidates(b);
    assert.deepEqual(candidates, [[0, 0]]); // corner 0 has distance 1 to Red piece
});

test('getAllStepCosts computes consistent costs and marks minimum as best', () => {
    const board = new Board(6);
    const costs = getAllStepCosts(board);
    assert.equal(costs.size, 21);
    const corner0 = costs.get('0-0');
    assert.ok(corner0);
    assert.equal(corner0.cost, 12);
    assert.equal(corner0.isBest, true);

    const center = costs.get('3-1');
    assert.ok(center);
    assert.ok(center.cost > corner0.cost);
    assert.equal(center.isBest, false);
});

test('midgame tactical evaluation minimizes StepCost at zero depth', () => {
    const random = rng(7);
    for (let i = 0; i < 50; i++) {
        const board = randomBoard(random, 4 + Math.floor(random() * 11)); // plies 4..14
        const candidates = phaseBotCandidates(board, { depth1: 0, depth2: 0, tail: 4 });
        assert.ok(candidates.length > 0);
        for (const [r, c] of candidates) {
            assert.equal(board.at(r, c), 0);
        }
    }
});

test('endgame moves are exact', () => {
    const random = rng(2);
    for (let i = 0; i < 50; i++) {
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
        while (!board.isGameOver()) {
            const mv = phaseBotMove(board, random);
            assert.notEqual(mv, null);
            board = board.play(...mv);
        }
        assert.equal(phaseBotMove(board, random), null);
    }
});

const GOLDEN_POSITIONS = [{"moves":null,"ply":0,"candidates":[0,15,20]},{"moves":null,"ply":0,"candidates":[0,15,20]},{"moves":null,"ply":0,"candidates":[0,15,20]},{"moves":[7],"ply":1,"candidates":[0,15,20]},{"moves":[8],"ply":1,"candidates":[0,15,20]},{"moves":[11],"ply":1,"candidates":[15]},{"moves":[14,17],"ply":2,"candidates":[15]},{"moves":[1,15],"ply":2,"candidates":[20]},{"moves":[2,4],"ply":2,"candidates":[0,15,20]},{"moves":[8,11,2],"ply":3,"candidates":[0]},{"moves":[20,19,10],"ply":3,"candidates":[15]},{"moves":[16,3,20],"ply":3,"candidates":[15]},{"moves":[9,13,11,18],"ply":4,"candidates":[15]},{"moves":[3,19,12,11],"ply":4,"candidates":[20]},{"moves":[17,11,14,16],"ply":4,"candidates":[20]},{"moves":[14,4,20,17,19],"ply":5,"candidates":[15]},{"moves":[18,8,10,0,16],"ply":5,"candidates":[15]},{"moves":[11,8,9,17,4],"ply":5,"candidates":[16]},{"moves":[9,15,3,6,4,8],"ply":6,"candidates":[5]},{"moves":[17,10,15,3,4,7],"ply":6,"candidates":[16]},{"moves":[3,8,6,19,12,2],"ply":6,"candidates":[7]},{"moves":[14,5,10,18,13,7,4],"ply":7,"candidates":[6]},{"moves":[3,11,19,14,13,9,7],"ply":7,"candidates":[20]},{"moves":[14,2,18,11,15,3,19],"ply":7,"candidates":[20]},{"moves":[4,14,5,17,19,20,0,3],"ply":8,"candidates":[1]},{"moves":[2,14,12,18,6,10,8,19],"ply":8,"candidates":[20]},{"moves":[20,1,16,11,2,12,15,17],"ply":8,"candidates":[0]},{"moves":[3,6,9,2,19,4,0,14,5],"ply":9,"candidates":[15]},{"moves":[8,2,4,16,12,1,20,14,6],"ply":9,"candidates":[0]},{"moves":[19,5,17,9,13,4,8,11,18],"ply":9,"candidates":[20]},{"moves":[16,3,15,14,5,17,19,13,2,11],"ply":10,"candidates":[20,0,1,4,10,9,18,7]},{"moves":[15,7,13,11,0,16,14,9,3,19],"ply":10,"candidates":[1,2,4,8,5]},{"moves":[3,2,17,5,10,7,9,1,19,6],"ply":10,"candidates":[20,14,15,0,13,4]},{"moves":[0,6,13,2,15,12,14,18,9,10,8],"ply":11,"candidates":[17,11,16,19,20]},{"moves":[5,3,10,19,6,20,15,9,16,0,12],"ply":11,"candidates":[14,1,2,11]},{"moves":[17,0,16,20,4,13,14,8,15,10,19],"ply":11,"candidates":[9,5,18]},{"moves":[17,19,1,3,11,18,7,9,13,5,16,14],"ply":12,"candidates":[12,15,6,10]},{"moves":[0,7,1,15,16,3,11,17,4,20,18,9],"ply":12,"candidates":[12,8]},{"moves":[17,1,7,15,13,3,16,14,11,20,2,10],"ply":12,"candidates":[12,4,5,9]},{"moves":[7,5,9,0,17,15,3,16,12,11,10,2,19],"ply":13,"candidates":[18]},{"moves":[1,19,13,7,3,15,14,9,4,10,11,17,8],"ply":13,"candidates":[16,18,6,12]},{"moves":[0,2,10,3,18,19,14,6,17,5,13,11,4],"ply":13,"candidates":[7,9,12]},{"moves":[17,2,5,8,6,10,1,18,12,20,9,16,19,15],"ply":14,"candidates":[13,0,14]},{"moves":[18,8,12,7,11,10,3,6,14,15,4,20,5,0],"ply":14,"candidates":[9,13,19]},{"moves":[2,20,7,10,13,4,18,17,0,3,11,12,8,15],"ply":14,"candidates":[5,9]},{"moves":[20,1,11,13,4,7,10,18,9,2,14,3,16,5,19],"ply":15,"candidates":[12]},{"moves":[18,16,9,3,1,19,10,7,4,11,13,20,14,0,6],"ply":15,"candidates":[17,15,12]},{"moves":[3,16,13,6,12,17,0,20,7,11,15,1,8,2,14],"ply":15,"candidates":[10,18,19]},{"moves":[9,5,15,14,12,2,1,4,7,8,11,17,19,10,16,0],"ply":16,"candidates":[20]},{"moves":[17,0,4,6,15,1,20,9,13,11,12,16,8,10,7,14],"ply":16,"candidates":[3]},{"moves":[12,14,11,1,15,5,13,20,8,0,3,4,18,10,17,2],"ply":16,"candidates":[16,19]},{"moves":[3,0,6,15,20,14,5,8,4,11,16,7,13,9,2,12,10],"ply":17,"candidates":[1]},{"moves":[9,14,16,17,12,4,6,19,5,7,1,2,0,18,11,10,13],"ply":17,"candidates":[15,20]},{"moves":[18,20,17,7,3,2,10,1,4,16,12,15,11,8,9,0,14],"ply":17,"candidates":[19]},{"moves":[16,11,0,14,6,15,13,12,2,8,10,3,7,19,4,9,20,18],"ply":18,"candidates":[1]},{"moves":[18,3,20,17,16,10,5,7,8,15,2,6,11,19,0,14,1,9],"ply":18,"candidates":[4]},{"moves":[17,14,0,11,12,15,20,8,18,13,16,7,10,19,1,4,9,2],"ply":18,"candidates":[5]},{"moves":[12,3,16,18,5,7,17,8,10,14,6,13,9,20,0,11,19,4,15],"ply":19,"candidates":[1]},{"moves":[6,2,7,14,9,3,15,8,5,0,1,19,11,20,17,16,18,13,10],"ply":19,"candidates":[4]},{"moves":[12,0,6,1,13,7,15,19,20,2,8,5,4,3,14,17,11,16,10],"ply":19,"candidates":[18]}];

test('matches Go RuleBot golden positions 1:1 across plies 0..19', () => {
    for (const [i, g] of GOLDEN_POSITIONS.entries()) {
        let b = new Board(6);
        for (const m of (g.moves || [])) {
            const [r, c] = coord(m);
            b = b.play(r, c);
        }
        const cands = phaseBotCandidates(b).map(([r, c]) => idx(r, c)).sort((a, b) => a - b);
        const expected = [...g.candidates].sort((a, b) => a - b);
        assert.deepEqual(cands, expected, `Mismatch at golden #${i} ply ${g.ply}: got ${cands}, want ${expected}`);
    }
});
