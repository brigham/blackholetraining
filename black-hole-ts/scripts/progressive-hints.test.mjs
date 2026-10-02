import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Board } from '@brigh-am/black-hole-board/game';
import { verifiedBestCell, ruleHint } from '../src/progressiveHints.ts';

const board = new Board(2).play(0, 0);
const hint = value => ({ value, result: value > 0 ? 'W' : value < 0 ? 'L' : 'D' });

test('partial or pending evaluations never name a best move', () => {
    assert.equal(verifiedBestCell(board, new Map([['1-0', hint(100)]]), false), undefined);
    assert.equal(verifiedBestCell(board, new Map([['1-0', hint(100)], ['1-1', hint(1)]]), true), undefined);
});

test('complete evaluations choose the highest exact margin from mover perspective', () => {
    assert.equal(board.nextMove(), -1); // Orange's turn; hints are already perspective-correct.
    assert.equal(verifiedBestCell(board, new Map([['1-0', hint(-7)], ['1-1', hint(-2)]]), false), '1-1');
    assert.equal(verifiedBestCell(board, new Map([['1-0', hint(3)], ['1-1', hint(3)]]), false), '1-0');
});

test('occupied-cell replacements and nonfinite scores cannot masquerade as complete', () => {
    assert.equal(verifiedBestCell(board, new Map([['0-0', hint(5)], ['1-1', hint(2)]]), false), undefined);
    assert.equal(verifiedBestCell(board, new Map([['1-0', hint(NaN)], ['1-1', hint(2)]]), false), undefined);
    assert.equal(verifiedBestCell(board, new Map([['1-0', hint(Infinity)], ['1-1', hint(2)]]), false), undefined);
});

test('finished games never reveal a suggested move', () => {
    assert.equal(verifiedBestCell(board.play(1, 0), new Map([['1-1', hint(2)]]), false), undefined);
});

test('rule tip teaches the final choice and early placement without claiming a best move', () => {
    assert.match(ruleHint(board), /two possible black holes/);
    assert.match(ruleHint(new Board()), /only placement changes/);
});
