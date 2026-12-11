import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { Board } from '../src/black_hole_game.ts';
import { loadInProgressGame, saveInProgressGame, clearInProgressGame } from '../src/gamePersistence.ts';

const key = 'black-hole:in-progress-game';
let values;
const settings = { aiPlayers: [2], playerName: 'Ada', selectedModelId: 'hard', useBookOpponent: true,
    allowUndo: true, showHints: false, showHintValues: false, showCellPoints: true };
const oldRecord = { version: 1, rows: 6, moves: [[5, 1], [4, 3], [2, 0]], ...settings,
    assists: ['hint'], retiredOverlay: true, unknownSetting: { enabled: true } };

beforeEach(() => {
    values = new Map();
    globalThis.window = { localStorage: {
        getItem: name => values.get(name) ?? null,
        setItem: (name, value) => values.set(name, value),
        removeItem: name => values.delete(name),
    } };
});

test('restores old legal records and drops retired and unknown settings on the next save', () => {
    values.set(key, JSON.stringify(oldRecord));
    const restored = loadInProgressGame();
    assert.ok(restored);
    assert.equal(restored.board.at(5, 1), 1);
    assert.equal(restored.board.at(4, 3), -1);
    assert.equal(restored.board.at(2, 0), 2);
    const { board, ...restoredSettings } = restored;
    assert.deepEqual(restoredSettings, settings);
    saveInProgressGame(board, restoredSettings);
    assert.deepEqual(JSON.parse(values.get(key)), { version: 1, rows: 6, moves: oldRecord.moves, ...settings });
});

test('writes only recognized settings even when callers supply legacy properties', () => {
    saveInProgressGame(new Board().play(0, 0), { ...settings, retiredOverlay: true, unknownSetting: 123 });
    assert.deepEqual(JSON.parse(values.get(key)), { version: 1, rows: 6, moves: [[0, 0]], ...settings });
});

test('defaults missing optional settings while preserving the game', () => {
    const record = { ...oldRecord };
    delete record.showCellPoints;
    values.set(key, JSON.stringify(record));
    const restored = loadInProgressGame();
    assert.ok(restored);
    assert.equal(restored.board.filled, 3);
    assert.equal(restored.showCellPoints, false);
});

test('rejects illegal move histories and removes unusable saved records', () => {
    for (const moves of [[[0, 0], [0, 0]], [[6, 0]], [[2, 3]], [[1.2, 0]], [], [[0, 0, 1]]]) {
        values.set(key, JSON.stringify({ ...oldRecord, moves }));
        assert.equal(loadInProgressGame(), null);
        assert.equal(values.has(key), false);
    }
});

test('removes the saved game and tolerates unavailable storage', () => {
    values.set(key, JSON.stringify(oldRecord));
    clearInProgressGame();
    assert.equal(values.has(key), false);
    Object.defineProperty(globalThis.window, 'localStorage', { get: () => { throw new Error('blocked'); } });
    assert.equal(loadInProgressGame(), null);
    assert.doesNotThrow(() => saveInProgressGame(new Board().play(0, 0), settings));
    assert.doesNotThrow(clearInProgressGame);
});
