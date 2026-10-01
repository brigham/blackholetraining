import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { before, test } from 'node:test';
import { bestPuzzleMove, generatePuzzle, PUZZLE_LEVELS, puzzleStars } from '../src/puzzles.ts';

before(async () => {
    await import('../public/wasm_exec.js');
    const go = new globalThis.Go();
    go.env = { ...go.env, TT_BITS: '20' };
    const { instance } = await WebAssembly.instantiate(
        await readFile(new URL('../public/solver6.wasm', import.meta.url)), go.importObject);
    void go.run(instance);
});

function cellsOf(board) {
    return Array.from({ length: board.rows }, (_, row) =>
        Array.from({ length: row + 1 }, (_, col) => board.at(row, col))).flat();
}

async function evaluate(board) {
    const result = globalThis.blackHoleEvaluateMoves(cellsOf(board));
    assert.equal(result.error, undefined);
    return result.moves.map(({ move, score }) => {
        const row = Math.floor((Math.sqrt(8 * move + 1) - 1) / 2);
        return { row, col: move - row * (row + 1) / 2, score };
    });
}

// Independent exhaustive reference, using the web board's actual final scores.
// Checks score orientation and the Go/TS rule agreement as well as solvability.
function exhaustive(board) {
    if (board.isGameOver()) {
        const scores = board.scores();
        return scores.player1 - scores.player2;
    }
    const values = [];
    for (let row = 0; row < board.rows; row++) {
        for (let col = 0; col <= row; col++) {
            if (board.at(row, col) === 0) values.push(exhaustive(board.play(row, col)));
        }
    }
    return board.nextMove() > 0 ? Math.max(...values) : Math.min(...values);
}

for (let level = 0; level < PUZZLE_LEVELS.length; level++) {
    test(`level ${level + 1}: legal, reproducible, exact win with the requested choices`, async () => {
        const puzzle = await generatePuzzle(level, 0, evaluate);
        const duplicate = await generatePuzzle(level, 0, evaluate);
        assert.deepEqual(cellsOf(puzzle.board), cellsOf(duplicate.board));
        const settings = PUZZLE_LEVELS[level];
        assert.equal(puzzle.board.cellCount - puzzle.board.filled - 1, settings.remaining);
        const sign = puzzle.human === 1 ? 1 : -1;
        const moves = await evaluate(puzzle.board);
        const wins = moves.filter(move => move.score * sign > 0);
        assert.ok(wins.length >= settings.minWins && wins.length <= settings.maxWins);
        assert.ok(wins.length < moves.length);
        for (const move of moves) {
            assert.equal(move.score, exhaustive(puzzle.board.play(move.row, move.col)));
        }
        let board = puzzle.board;
        while (!board.isGameOver()) {
            const move = bestPuzzleMove(board, await evaluate(board));
            board = board.play(move.row, move.col);
        }
        const final = board.scores();
        assert.ok((final.player1 - final.player2) * sign > 0);
        assert.equal(puzzle.bestMargin, (final.player1 - final.player2) * sign);
        assert.equal(puzzleStars((final.player1 - final.player2) * sign, puzzle.bestMargin), 3);

        // A wrong first choice cannot beat this opponent, even with perfect
        // recovery. Includes both the Red and Blue player perspectives.
        const wrong = moves.find(move => move.score * sign <= 0);
        board = puzzle.board.play(wrong.row, wrong.col);
        while (!board.isGameOver()) {
            const move = bestPuzzleMove(board, await evaluate(board));
            board = board.play(move.row, move.col);
        }
        const failed = board.scores();
        assert.ok((failed.player1 - failed.player2) * sign <= 0);
        assert.equal(puzzleStars((failed.player1 - failed.player2) * sign, puzzle.bestMargin), 0);
    });
}

test('alternate positions meet the same requirements', async () => {
    for (let level = 0; level < PUZZLE_LEVELS.length; level++) {
        const original = await generatePuzzle(level, 0, evaluate);
        for (let variant = 1; variant <= 3; variant++) {
            const puzzle = await generatePuzzle(level, variant, evaluate);
            assert.notDeepEqual(cellsOf(original.board), cellsOf(puzzle.board));
        }
    }
});

test('star tiers grade winning margin, including small and odd optimal margins', () => {
    assert.deepEqual([-1, 0, 1, 4, 5, 9, 10].map(margin => puzzleStars(margin, 10)), [0, 0, 1, 1, 2, 2, 3]);
    assert.deepEqual([1, 2, 3, 4, 5].map(margin => puzzleStars(margin, 5)), [1, 1, 2, 2, 3]);
    assert.equal(puzzleStars(1, 1), 3);
    assert.equal(puzzleStars(1, 2), 2);
    assert.equal(puzzleStars(2, 2), 3);
});

test('cancelled generation stops before asking the solver', async () => {
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(generatePuzzle(0, 0, () => assert.fail('should not evaluate'), controller.signal),
        { name: 'AbortError' });
});

test('opponent preserves wins and draws for both colors', async () => {
    for (const level of [0, 2]) {
        const { board } = await generatePuzzle(level, 0, evaluate);
        const sign = board.nextMove() > 0 ? 1 : -1;
        const options = [-3, 0, 4].map((value, col) => ({ row: 5, col, score: value * sign }));
        assert.equal(bestPuzzleMove(board, options).score * sign, 4);
        assert.equal(bestPuzzleMove(board, options.slice(0, 2)).score * sign, 0);
    }
});
