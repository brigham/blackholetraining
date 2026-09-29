// Pins the claims the video makes to the extracted data (data/facts.json)
// and the shared board model. Run: npm test
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {FACTS, GAME, swallowed, neighbors} from '../src/board.js';

test('6-row: every one of the 21 openings wins by exactly 1', () => {
  assert.equal(FACTS.root6.score, 1);
  const vals = Object.values(FACTS.root6.moves);
  assert.equal(vals.length, 21);
  assert.ok(vals.every((v) => v === 1));
});

test('5-row: solved draw from all 15 openings', () => {
  assert.equal(FACTS.root5.score, 0);
  const vals = Object.values(FACTS.root5.moves);
  assert.equal(vals.length, 15);
  assert.ok(vals.every((v) => v === 0));
});

test('book sizes quoted on screen', () => {
  const c = FACTS.plyCounts;
  assert.deepEqual([0, 1, 2, 3, 4, 5].map((p) => c[p]), [1, 5, 73, 1333, 23940, 406920]);
  assert.equal(Object.values(c).reduce((a, b) => a + b, 0), 432272);
  const d = FACTS.ply5ValueDist, tot = Object.values(d).reduce((a, b) => a + b, 0);
  assert.equal(Math.round(((d[0] + d[1]) / tot) * 100), 91);
});

test('perfect game: value +1 at every ply, final tally 11 vs 12', () => {
  assert.ok(GAME.plies.every((p) => p.value === 1));
  const s = swallowed(GAME.cells);
  assert.deepEqual(s, {player1: 11, player2: 12});
  assert.equal(neighbors(GAME.hole).length, 4);
  assert.deepEqual(GAME.plies[19].scores, {1: 8, 2: 1});
});

test('twin corners: 17 legal moves, only corner 15 keeps the win', () => {
  const sc = FACTS.twins.scores;
  assert.equal(Object.keys(sc).length, 17);
  assert.deepEqual(Object.entries(sc).filter(([, v]) => v > 0).map(([k]) => k), ['15']);
  assert.equal(sc[20], 0);
  assert.equal(neighbors(15).length, 2);
  assert.equal(neighbors(20).length, 2);
});
