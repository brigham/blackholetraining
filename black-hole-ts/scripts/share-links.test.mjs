import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Board } from '../src/black_hole_game.ts';
import { encodeBoard, decodeBoard, makeShareUrl, shareBoard } from '../src/shareLinks.ts';

for (const rows of [5, 6]) {
    test(`round trips every stage of a ${rows}-row game, including scores`, () => {
        let board = new Board(rows);
        for (let row = rows - 1; row >= 0; row--) {
            for (let col = row; col >= 0; col--) {
                const restored = decodeBoard(encodeBoard(board));
                assert.ok(restored);
                assert.equal(restored.filled, board.filled);
                assert.equal(restored.rows, rows);
                assert.deepEqual(restored.scores(), board.scores());
                for (let r = 0; r < rows; r++) for (let c = 0; c <= r; c++) assert.equal(restored.at(r, c), board.at(r, c));
                if (!board.isGameOver()) board = board.play(row, col);
            }
        }
    });
}

test('rejects malformed, duplicate, oversized and out-of-range moves', () => {
    for (const payload of ['', '2.6.0', '1.7.0', '1.6.00', '1.5.k', '1.6.z', '1.6.0123456789abcdefghijk', '1.6.' + '0'.repeat(100000), '1.6.<script>', '1.6.0\n']) {
        assert.equal(decodeBoard(payload), null, payload.slice(0, 40));
    }
    assert.throws(() => encodeBoard(new Board(4)));
    assert.throws(() => encodeBoard(new Board(6, [[1], [1, 0], [0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0]], 2)));
});

test('shares exact starting position without result data', async () => {
    globalThis.window = { location: { href: 'https://example.test/blackhole/#/home' } };
    const board = new Board().play(4, 2).play(5, 3);
    const url = makeShareUrl('puzzle', board);
    assert.equal(new URL(url).hash, '#/puzzle/1.6.ci');
    let copied;
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async text => { copied = text; } } } });
    assert.equal(await shareBoard('puzzle', board), 'copied');
    assert.equal(copied, url);
    globalThis.navigator.clipboard.writeText = async () => { throw new Error('denied'); };
    await assert.rejects(shareBoard('puzzle', board), /Could not copy/);
});
