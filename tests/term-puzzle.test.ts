import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addRank, fmtTime, goal, isSolvable, isSolved, newPuzzle, parseRank, PUZZLE_SIZES, slideAt, slideDir,
  type PuzzleSize, type PuzzleState, type RankEntry,
} from '../web/src/lib/term/games/puzzle.ts';

const board = (rows: number[][], moves = 0): PuzzleState => ({ size: rows.length as PuzzleSize, cells: rows.flat(), moves, state: 'play' });

/** A small seeded random source so shuffles repeat. */
function seeded(seed: number) {
  let x = seed >>> 0;
  return () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 2 ** 32; };
}

/** Every board reachable from the goal by `n` random slides: solvable by construction. */
function scrambled(size: PuzzleSize, n: number, rng: () => number): number[] {
  let s: PuzzleState = { size, cells: goal(size), moves: 0, state: 'play' };
  const dirs = ['up', 'down', 'left', 'right'] as const;
  for (let i = 0; i < n; i++) {
    const next = slideDir({ ...s, state: 'play' }, dirs[Math.floor(rng() * 4)]);
    s = next;
  }
  return s.cells;
}

test('puzzle: the goal is 1..n*n-1 with the gap last, and it counts as solved and solvable', () => {
  assert.deepEqual(goal(3), [1, 2, 3, 4, 5, 6, 7, 8, 0]);
  for (const n of PUZZLE_SIZES) {
    assert.ok(isSolved(goal(n)));
    assert.ok(isSolvable(n, goal(n)));
  }
});

test('puzzle: boards reached by slides are solvable; one swapped pair is not', () => {
  const rng = seeded(7);
  for (const n of PUZZLE_SIZES) {
    for (let k = 0; k < 40; k++) {
      const cells = scrambled(n, 200, rng);
      assert.ok(isSolvable(n, cells), `${n}x${n} ${cells.join(',')}`);
      const a = cells.findIndex((v) => v), b = cells.findIndex((v, i) => v && i > a);
      const swapped = cells.slice();
      [swapped[a], swapped[b]] = [swapped[b], swapped[a]];
      assert.ok(!isSolvable(n, swapped));
    }
  }
});

test('puzzle: a new board is solvable, unsolved, and holds every number once', () => {
  for (const n of PUZZLE_SIZES) {
    for (let k = 0; k < 50; k++) {
      const s = newPuzzle(n, seeded(k * 31 + n));
      assert.equal(s.cells.length, n * n);
      assert.deepEqual(s.cells.slice().sort((a, b) => a - b), goal(n).slice().sort((a, b) => a - b));
      assert.ok(isSolvable(n, s.cells));
      assert.ok(!isSolved(s.cells));
      assert.equal(s.moves, 0);
      assert.equal(s.state, 'play');
    }
  }
});

test('puzzle: a direction moves the neighbouring tile into the gap', () => {
  const s = board([[1, 2, 3], [4, 0, 5], [7, 8, 6]]);
  assert.deepEqual(slideDir(s, 'left').cells, [1, 2, 3, 4, 5, 0, 7, 8, 6]);
  assert.deepEqual(slideDir(s, 'right').cells, [1, 2, 3, 0, 4, 5, 7, 8, 6]);
  assert.deepEqual(slideDir(s, 'up').cells, [1, 2, 3, 4, 8, 5, 7, 0, 6]);
  assert.deepEqual(slideDir(s, 'down').cells, [1, 0, 3, 4, 2, 5, 7, 8, 6]);
  assert.equal(slideDir(s, 'left').moves, 1);
  // Gap in a corner: no tile comes from outside the board.
  const corner = board([[0, 1, 2], [3, 4, 5], [6, 7, 8]]);
  assert.equal(slideDir(corner, 'right'), corner);
  assert.equal(slideDir(corner, 'down'), corner);
});

test('puzzle: a click slides the whole run toward the gap and counts each tile', () => {
  const s = board([[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12], [0, 13, 14, 15]]);
  const r = slideAt(s, 15);
  assert.deepEqual(r.cells.slice(12), [13, 14, 15, 0]);
  assert.equal(r.moves, 3);
  assert.equal(r.state, 'won');
  const col = slideAt(s, 0);
  assert.deepEqual([col.cells[0], col.cells[4], col.cells[8], col.cells[12]], [0, 1, 5, 9]);
  assert.equal(col.moves, 3);
  // Not in the gap's row or column, or the gap itself: nothing happens.
  assert.equal(slideAt(s, 5), s);
  assert.equal(slideAt(s, 12), s);
  // A finished board does not move.
  assert.equal(slideAt(r, 14), r);
});

test('puzzle: the last slide into place wins', () => {
  const s = board([[1, 2, 3], [4, 5, 6], [7, 0, 8]]);
  const r = slideDir(s, 'left');
  assert.equal(r.state, 'won');
  assert.ok(isSolved(r.cells));
});

test('puzzle: the ranking keeps the five fastest, fewer moves breaking a tie', () => {
  let list: RankEntry[] = [];
  for (const ms of [9000, 5000, 7000, 3000, 8000]) list = addRank(list, { ms, moves: 50, at: ms }).list;
  assert.deepEqual(list.map((e) => e.ms), [3000, 5000, 7000, 8000, 9000]);
  const slow = addRank(list, { ms: 9500, moves: 10, at: 1 });
  assert.equal(slow.place, 0);
  assert.equal(slow.list.length, 5);
  const tie = addRank(list, { ms: 5000, moves: 40, at: 99999 });
  assert.equal(tie.place, 2);
  assert.deepEqual(tie.list.map((e) => e.ms), [3000, 5000, 5000, 7000, 8000]);
  assert.equal(addRank([], { ms: 1, moves: 1, at: 1 }).place, 1);
});

test('puzzle: a stored ranking drops anything malformed', () => {
  assert.deepEqual(parseRank(null), []);
  assert.deepEqual(parseRank('nope'), []);
  assert.deepEqual(parseRank('{"ms":1}'), []);
  assert.deepEqual(parseRank('[{"ms":1200,"moves":30,"at":5},{"ms":"x"},null,{"ms":0,"moves":1,"at":1}]'), [{ ms: 1200, moves: 30, at: 5 }]);
});

test('puzzle: times read m:ss.t', () => {
  assert.equal(fmtTime(0), '0:00.0');
  assert.equal(fmtTime(5349), '0:05.3');
  assert.equal(fmtTime(65_300), '1:05.3');
  assert.equal(fmtTime(3_600_000), '60:00.0');
});
