// Pins the claims the video makes to the extracted data (data/facts.json)
// and the shared board model. Run: npm test
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {FACTS, GAME, swallowed, neighbors, rc, symMaps} from '../src/board.js';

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

// Patterns scene. Steps between cells on the triangular grid.
const steps = (a, b) => {
  const [r1, c1] = rc(a), [r2, c2] = rc(b);
  const dr = r2 - r1, dc = c2 - c1;
  return Math.max(Math.abs(dr), Math.abs(dc), Math.abs(dr - dc));
};
const P = FACTS.patterns;
const bad = (sc, pred) => Object.entries(sc).filter(([, v]) => pred(v)).map(([k]) => Number(k));

test('patterns: orange\'s bad first replies by opening', () => {
  const traps = (o) => bad(P.replies[o], (v) => v > 1);
  // corner: 16 par replies, 4 mistakes = exactly the cells 3 steps away
  assert.equal(Object.keys(P.replies[0]).length, 20);
  assert.ok(Object.values(P.replies[0]).every((v) => v === 1 || v === 2));
  const three = [...Array(21).keys()].filter((i) => steps(0, i) === 3);
  assert.deepEqual(traps(0).sort((a, b) => a - b), three);
  // beside a corner: one, 3 steps away
  assert.deepEqual(traps(1).map((i) => steps(1, i)), [3]);
  // middle of an edge: four, three at 3 steps and one at 2
  assert.deepEqual(traps(3).map((i) => steps(3, i)).sort(), [2, 3, 3, 3]);
  // both kinds of middle cell: none
  assert.deepEqual(traps(4), []);
  assert.deepEqual(traps(7), []);
});

test('patterns: blue\'s second move', () => {
  // one patch nine times in ten
  assert.equal(Math.round((P.onePatch.onePatch / P.onePatch.positions) * 10), 9);
  // the on-screen patch: five draws, all connected
  const draws = bad(P.examples['0-4'], (v) => v < 1);
  assert.equal(draws.length, 5);
  const seen = new Set([draws[0]]), stack = [draws[0]];
  while (stack.length) for (const n of neighbors(stack.pop())) if (draws.includes(n) && !seen.has(n)) { seen.add(n); stack.push(n); }
  assert.equal(seen.size, 5);
  // corner opening: about one move in ten is a mistake
  assert.equal(Math.round(P.byOpening[0].blue2Bad * 10), 1);
  // far edge between the corners: no draws at all (on screen: 17)
  assert.equal(Object.keys(P.examples['0-17']).length, 19);
  assert.ok(Object.values(P.examples['0-17']).every((v) => v >= 1));
  // middle opening: about half; the example has one winner, the bottom-left corner
  assert.equal(Math.round(P.byOpening[4].blue2Bad * 100), 52);
  assert.deepEqual(bad(P.examples['4-11'], (v) => v >= 1), [15]);
  assert.equal(Object.keys(P.examples['4-11']).length, 19);
});

test('patterns: by blue\'s third move the corner\'s head start is gone', () => {
  assert.equal(Math.round(P.byOpening[0].blue3Bad * 100), 42);
  assert.equal(Math.round(P.byOpening[4].blue3Bad * 100), 47);
});

test('symmetry: 21 starting cells, only 5 really different', () => {
  const maps = symMaps(6);
  const classes = new Set([...Array(21).keys()].map((i) => Math.min(...maps.map((m) => m[i]))));
  assert.equal(maps.length, 6);
  assert.equal(classes.size, 5);
  assert.equal(FACTS.plyCounts[1], 5);
});
