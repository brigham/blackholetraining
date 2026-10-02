import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Board} from '@brigh-am/black-hole-board/game';
import {analyzeCoaching, describeOutcome} from '../src/coaching.ts';

function complete(rows = 6) {
    let board = new Board(rows);
    for (let row = 0; row < rows; row++) {
        for (let col = 0; col <= row; col++) if (!board.isGameOver()) board = board.play(row, col);
    }
    return board;
}
function legal(board, score = 0) {
    const moves = [];
    for (let row = 0; row < board.rows; row++) {
        for (let col = 0; col <= row; col++) if (board.at(row, col) === 0) moves.push({row, col, score});
    }
    return moves;
}
function evaluateWithLosses(final, losses) {
    return async board => {
        const playerSign = Math.sign(board.nextMove());
        return legal(board, playerSign * 4).map(move => ({...move, score:
            final.at(move.row, move.col) === board.nextMove() ? playerSign * (4 - (losses[board.filled + 1] ?? 0)) : move.score}));
    };
}

test('outcomes flip Blue / Orange perspective', () => {
    assert.equal(describeOutcome(3, 1), 'win by 3');
    assert.equal(describeOutcome(3, 2), 'lose by 3');
    assert.equal(describeOutcome(-2, 2), 'win by 2');
    assert.equal(describeOutcome(0, 1), 'draw');
});

test('strongest loss selected; equal losses prefer earlier decision', async () => {
    const final = complete();
    const review = await analyzeCoaching(final, [1], evaluateWithLosses(final, {17: 3, 19: 8}));
    assert.equal(review.kind, 'improvement');
    assert.equal(review.moment.moveNumber, 19);
    assert.equal(review.moment.loss, 8);
    assert.equal(review.moment.played.score, -4);
    assert.equal(review.moment.best.score, 4);
    assert.match(review.moment.explanation, /perfect play/);
    assert.match(review.moment.explanation, /recorded move/);
    const tied = await analyzeCoaching(final, [1], evaluateWithLosses(final, {17: 5, 19: 5}));
    assert.equal(tied.moment.moveNumber, 17);
});

test('Orange minimizes P1 scores; returned loss is positive', async () => {
    const final = complete();
    const review = await analyzeCoaching(final, [2], evaluateWithLosses(final, {16: 2, 18: 6, 20: 1}));
    assert.equal(review.moment.player, 2);
    assert.equal(review.moment.moveNumber, 18);
    assert.equal(review.moment.loss, 6);
    assert.equal(review.moment.best.score, -4);
    assert.equal(review.moment.played.score, 2);
});

test('tied best moves affirm the played choice without criticism', async () => {
    const final = complete();
    const review = await analyzeCoaching(final, [1, 2], async board => legal(board));
    assert.equal(review.kind, 'best-play');
    assert.equal(review.moment.loss, 0);
    assert.deepEqual(review.moment.best, review.moment.played);
    assert.match(review.moment.explanation, /best move/);
    assert.doesNotMatch(review.moment.explanation, /improving|mistake/);
});

test('best-play selects strongest available verified outcome', async () => {
    const final = complete();
    const review = await analyzeCoaching(final, [1], async board => legal(board, board.filled === 18 ? 7 : 2));
    assert.equal(review.kind, 'best-play');
    assert.equal(review.moment.moveNumber, 19);
});

test('incomplete, nonfinite, duplicate, and occupied evaluations are rejected', async () => {
    const final = complete();
    for (const transform of [
        moves => moves.slice(1),
        moves => moves.map((move, index) => index === 0 ? {...move, score: NaN} : move),
        moves => moves.map((move, index) => index === 0 ? {...move, score: Infinity} : move),
        moves => moves.map((move, index) => index === 0 ? moves[1] : move),
        moves => moves.map((move, index) => index === 0 ? {row: 0, col: 0, score: 4} : move),
        moves => [...moves, {row: 20, col: 20, score: 100}],
    ]) assert.equal(await analyzeCoaching(final, [1], async board => transform(legal(board))), null);
});

test('unfinished, unsupported, invalid boards and missing humans never call evaluator', async () => {
    const evaluate = async () => {throw new Error('unexpected evaluation');};
    assert.equal(await analyzeCoaching(new Board(6), [1], evaluate), null);
    assert.equal(await analyzeCoaching(complete(4), [1], evaluate), null);
    assert.equal(await analyzeCoaching(complete(), [], evaluate), null);
    assert.equal(await analyzeCoaching(new Board(6, Array.from({length: 6}, (_, row) => Array(row + 1).fill(1)), 20), [1], evaluate), null);
});

test('only bounded human positions evaluated and progress counts complete', async () => {
    for (const rows of [5, 6]) {
        const final = complete(rows);
        const visited = [];
        const progress = [];
        const review = await analyzeCoaching(final, [1], async board => {
            assert.ok(board.cellCount - board.filled <= 6);
            assert.ok(board.cellCount - board.filled >= 2);
            assert.ok(board.nextMove() > 0);
            visited.push(board.filled);
            return legal(board);
        }, {onProgress: (done, total) => progress.push([done, total])});
        assert.ok(review);
        assert.equal(visited.length, 2);
        assert.deepEqual(progress, [[0, 2], [1, 2], [2, 2]]);
    }
});

test('cancellation before and during evaluation stops further calls', async () => {
    const final = complete();
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(analyzeCoaching(final, [1], async board => legal(board), {signal: controller.signal}), {name: 'AbortError'});
    const during = new AbortController();
    let calls = 0;
    await assert.rejects(analyzeCoaching(final, [1], async board => {
        calls++;
        during.abort();
        return legal(board);
    }, {signal: during.signal}), {name: 'AbortError'});
    assert.equal(calls, 1);
});

function fixture(payload) {
    let board = new Board(Number(payload[2]));
    for (const character of payload.slice(4)) {
        const cell = parseInt(character, 36);
        const row = Math.floor((Math.sqrt(8 * cell + 1) - 1) / 2);
        board = board.play(row, cell - row * (row + 1) / 2);
    }
    return board;
}
function exactMargin(board) {
    if (board.isGameOver()) {
        const scores = board.scores();
        return scores.player1 - scores.player2;
    }
    const scores = legal(board).map(move => exactMargin(board.play(move.row, move.col)));
    return board.nextMove() > 0 ? Math.max(...scores) : Math.min(...scores);
}
const exhaustive = async board => legal(board).map(move => ({...move, score: exactMargin(board.play(move.row, move.col))}));

test('real Blue endgame: exhaustive search finds a missed draw', async () => {
    const board = fixture('1.6.fghijkabcde678932015');
    const review = await analyzeCoaching(board, [1], exhaustive);
    assert.equal(review.kind, 'improvement');
    assert.equal(review.moment.moveNumber, 17);
    assert.equal(review.moment.played.score, -1);
    assert.equal(review.moment.best.score, 0);
    assert.equal(review.moment.loss, 1);
});

test('real Orange endgame: exhaustive search finds a missed win', async () => {
    const board = fixture('1.6.fghijkabcde678950234');
    const review = await analyzeCoaching(board, [2], exhaustive);
    assert.equal(review.kind, 'improvement');
    assert.equal(review.moment.moveNumber, 16);
    assert.equal(review.moment.played.score, 0);
    assert.equal(review.moment.best.score, -1);
    assert.equal(review.moment.loss, 1);
});
