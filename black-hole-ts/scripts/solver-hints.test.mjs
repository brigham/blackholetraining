import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { Board } from '@brigh-am/black-hole-board/game';
import { verifiedBestCell } from '../src/progressiveHints.ts';

// Exercise the real hook with deterministic book/solver responses, without
// loading browser workers or performing expensive midgame searches.
const code = ts.transpileModule(readFileSync(new URL('../src/useSolverHints.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;

function harness({ book = null, score = 4, depth = { minPly: 0, maxPly: 5, completeMaxPly: 5 } } = {}) {
    const slots = [];
    let cursor = 0;
    let effects = [];
    const calls = { book: [], solve: [] };
    const react = {
        useState(initial) {
            const index = cursor++;
            slots[index] ??= { value: initial };
            return [slots[index].value, value => { slots[index].value = value; }];
        },
        useEffect(effect, deps) {
            const index = cursor++;
            const previous = slots[index];
            if (!previous || deps.some((dep, i) => !Object.is(dep, previous.deps[i]))) {
                previous?.cleanup?.();
                const slot = slots[index] = { deps };
                effects.push(() => { slot.cleanup = effect(); });
            }
        },
    };
    const exports = {};
    runInNewContext(code, {
        exports, performance, console: { info() {}, error() {} },
        require(name) {
            if (name === 'react') return react;
            if (name === './black_hole_game') return { Board };
            if (name === './solverService') return {
                getSolver6BookDepth: async () => depth,
                getBookMoveScores: async board => { calls.book.push(board); return book; },
                getPositionScore: async board => { calls.solve.push(board); return score; },
            };
            throw new Error(`Unexpected import: ${name}`);
        },
    });
    return {
        calls,
        render(board, enabled = true) {
            cursor = 0;
            effects = [];
            const result = exports.useSolverHints(board, enabled);
            effects.forEach(effect => effect());
            return result;
        },
    };
}

function position(ply, rows = 6) {
    let board = new Board(rows);
    for (let row = 0; row < rows; row++) {
        for (let col = 0; col <= row; col++) {
            if (board.filled === ply) return board;
            board = board.play(row, col);
        }
    }
    return board;
}

const settle = () => new Promise(resolve => setImmediate(resolve));

test('exact hints continue through every ply after the opening book ends', async () => {
    for (let ply = 6; ply < 20; ply++) {
        const board = position(ply);
        const hook = harness();
        const waiting = hook.render(board);
        assert.equal(waiting.pending, true, `ply ${ply} must start a live search`);
        assert.equal(verifiedBestCell(board, waiting.hints, waiting.pending), undefined);
        await settle();
        const result = hook.render(board);
        assert.equal(result.pending, false);
        assert.equal(result.hints.size, board.cellCount - ply);
        assert.equal(hook.calls.solve.length, board.cellCount - ply);
        assert.ok(verifiedBestCell(board, result.hints, result.pending));
        for (const hint of result.hints.values()) {
            assert.equal(hint.value, board.nextMove() > 0 ? 4 : -4);
        }
    }
});

test('a book miss at ply five falls back to live hints', async () => {
    const board = position(5);
    const hook = harness();
    hook.render(board);
    await settle();
    hook.render(board); // Book depth has loaded; try the book before solving.
    await settle();
    const result = hook.render(board);
    assert.equal(hook.calls.book.length, 1);
    assert.equal(result.hints.size, 16);
    assert.equal(result.pending, false);
});

test('opening book hits produce hints without live solving', async () => {
    const board = position(2);
    const book = [];
    for (let row = 0; row < board.rows; row++) {
        for (let col = 0; col <= row; col++) {
            if (board.at(row, col) === 0) book.push({ row, col, score: 4 });
        }
    }
    const hook = harness({ book });
    hook.render(board);
    await settle();
    assert.equal(hook.render(board).pending, true);
    await settle();
    const result = hook.render(board);
    assert.equal(result.hints.size, 19);
    assert.equal(result.pending, false);
    assert.equal(hook.calls.solve.length, 0);
});

test('disabled hints and finished games never search', async () => {
    for (const [board, enabled] of [[position(6), false], [position(20), true]]) {
        const hook = harness();
        assert.equal(hook.render(board, enabled).pending, false);
        await settle();
        assert.equal(hook.render(board, enabled).hints.size, 0);
        assert.equal(hook.calls.solve.length, 0);
        assert.equal(hook.calls.book.length, 0);
    }
});
