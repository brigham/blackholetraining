import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Board} from '@brigh-am/black-hole-board/game';
import {coachingMoment} from '../src/coaching.ts';
import {analyzeReview, mistakeKind, mistakeLabel, reviewTimeline} from '../src/reviewAnalysis.ts';
import {encodeBoard, decodeBoard} from '../src/shareLinks.ts';

const final = decodeBoard('1.6.fghijkabcde678932015');
const positions = reviewTimeline(final);
const legal = (board, score = 0) => {
    const moves = [];
    for (let row = 0; row < board.rows; row++) {
        for (let col = 0; col <= row; col++) if (board.at(row, col) === 0) moves.push({row, col, score});
    }
    return moves;
};
const sources = overrides => ({depth: {minPly: 0, maxPly: 5}, book: async board => legal(board),
    evaluate: async board => legal(board), cache: new Map(), ...overrides});

test('book positions finish first, then live positions run from the ending backward', async () => {
    const calls = [];
    const snapshots = [];
    await analyzeReview(positions, sources({
        book: async board => { calls.push(['book', board.filled]); return legal(board); },
        evaluate: async board => { calls.push(['live', board.filled]); return legal(board); },
    }), {onUpdate: progress => snapshots.push(progress)});
    assert.deepEqual(calls, [
        ...Array.from({length: 6}, (_, i) => ['book', i]),
        ...Array.from({length: 14}, (_, i) => ['live', 19 - i]),
    ]);
    const done = snapshots.at(-1);
    assert.equal(done.phase, 'complete');
    assert.equal(done.decisions.length, 20);
    assert.ok(done.decisions.every(decision => decision.state === 'complete'));
    assert.equal(done.decisions[16].moment.moveNumber, 17);
    assert.equal(done.decisions[16].moment.board.filled, 16);
    assert.equal(snapshots[0].decisions[0].state, 'queued', 'published snapshots never mutate');
});

test('a book miss waits until its turn in the reverse live pass', async () => {
    const calls = [];
    await analyzeReview(positions, sources({
        book: async board => board.filled === 5 ? null : legal(board),
        evaluate: async board => { calls.push(board.filled); return legal(board); },
    }), {onUpdate() {}});
    assert.deepEqual(calls, Array.from({length: 15}, (_, i) => 19 - i));
});

test('cached verified results make revisiting a game search-free', async () => {
    const cache = new Map();
    await analyzeReview(positions, sources({cache}), {onUpdate() {}});
    await analyzeReview(positions, sources({cache,
        book: async () => assert.fail('unexpected book lookup'),
        evaluate: async () => assert.fail('unexpected live search'),
    }), {onUpdate(progress) {
        assert.ok(progress.decisions.every(decision => decision.state === 'complete'));
    }});
    assert.equal(cache.size, 20);
});

test('pending search publishes earlier results without waiting, and abort suppresses late results', async () => {
    let finish;
    const controller = new AbortController();
    const snapshots = [];
    const cache = new Map();
    const running = analyzeReview(positions, sources({cache,
        evaluate: () => new Promise(resolve => { finish = resolve; }),
    }), {signal: controller.signal, onUpdate: value => snapshots.push(value)});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(snapshots.at(-1).decisions[19].state, 'running');
    assert.equal(snapshots.at(-1).decisions.filter(d => d.state === 'complete').length, 6);
    const count = snapshots.length;
    controller.abort();
    finish(legal(positions[19]));
    await assert.rejects(running, {name: 'AbortError'});
    assert.equal(snapshots.length, count);
    assert.equal(cache.size, 6);
});

test('invalid and failed evaluations stay unavailable while other decisions finish', async () => {
    let done;
    await analyzeReview(positions, sources({
        evaluate: async board => {
            if (board.filled === 19) throw new Error('worker failed');
            if (board.filled === 18) return legal(board).slice(1);
            return legal(board);
        },
    }), {onUpdate: progress => { done = progress; }});
    assert.equal(done.decisions[19].state, 'unavailable');
    assert.equal(done.decisions[18].state, 'unavailable');
    assert.equal(done.decisions.filter(d => d.state === 'complete').length, 18);
});

test('missing opening data does not launch impractical standard-board searches', async () => {
    const visited = [];
    let done;
    await analyzeReview(positions, sources({depth: null,
        evaluate: async board => { visited.push(board.filled); return legal(board); },
    }), {onUpdate: progress => { done = progress; }});
    assert.deepEqual(visited, Array.from({length: 15}, (_, i) => 19 - i));
    assert.ok(done.decisions.slice(0, 5).every(d => d.state === 'unavailable'));
});

test('unfinished and empty games reconstruct correctly without changing the recording', async () => {
    const unfinished = positions[12];
    const original = encodeBoard(unfinished);
    const timeline = reviewTimeline(unfinished);
    assert.equal(timeline.length, 13);
    timeline.forEach((board, i) => assert.equal(board.filled, i));
    await analyzeReview(timeline, sources(), {onUpdate() {}});
    assert.equal(encodeBoard(unfinished), original);
    let done;
    await analyzeReview(reviewTimeline(new Board(6)), sources(), {onUpdate: progress => {done = progress;}});
    assert.equal(done.phase, 'complete');
    assert.deepEqual(done.decisions, []);
});

test('all small-board book lookups precede reverse live fallback', async () => {
    const timeline = reviewTimeline(new Board(5).play(0, 0).play(1, 0));
    const calls = [];
    await analyzeReview(timeline, sources({
        book: async board => { calls.push(['book', board.filled]); return null; },
        evaluate: async board => { calls.push(['live', board.filled]); return legal(board); },
    }), {onUpdate() {}});
    assert.deepEqual(calls, [['book', 0], ['book', 1], ['live', 1], ['live', 0]]);
});

test('severity uses the mover perspective and distinguishes outcome loss from margin loss', () => {
    for (const player of [1, 2]) {
        const board = positions[player === 1 ? 16 : 17];
        const sign = player === 1 ? 1 : -1;
        for (const [best, played, expected] of [[4, 0, 'lost-win'], [4, -2, 'lost-win'], [0, -1, 'lost-draw'],
            [5, 2, 'margin'], [-1, -5, 'margin'], [3, 3, null]]) {
            const moves = legal(board, best * sign);
            moves[0].score = played * sign;
            const moment = coachingMoment(board, moves[0].row, moves[0].col, moves);
            assert.equal(moment.player, player);
            assert.equal(moment.loss, best - played);
            assert.equal(mistakeKind(moment), expected);
            assert.ok(mistakeLabel(moment));
        }
    }
});

function exhaustive(board) {
    if (board.isGameOver()) {
        const scores = board.scores();
        return scores.player1 - scores.player2;
    }
    const scores = legal(board).map(move => exhaustive(board.play(move.row, move.col)));
    return board.nextMove() > 0 ? Math.max(...scores) : Math.min(...scores);
}

test('real recorded missed draw is marked at move 17, with a verified alternative', () => {
    const before = positions[16];
    const scores = legal(before).map(move => ({...move, score: exhaustive(before.play(move.row, move.col))}));
    const played = scores.find(move => positions[17].at(move.row, move.col) !== before.at(move.row, move.col));
    const moment = coachingMoment(before, played.row, played.col, scores);
    assert.equal(moment.moveNumber, 17);
    assert.equal(moment.played.score, -1);
    assert.equal(moment.best.score, 0);
    assert.equal(mistakeKind(moment), 'lost-draw');
});
