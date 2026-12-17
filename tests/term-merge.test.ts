import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isStuck, keepGoing, lines, MERGE_GOAL, MERGE_SIZES, newMerge, settle, slide, slideLine, type MergeSize, type MergeState,
} from '../web/src/lib/term/games/merge.ts';

/** A board from rows of values (0 empty), every tile settled with ids in reading order. */
function board(rows: number[][], extra: Partial<MergeState> = {}): MergeState {
  const size = rows.length as MergeSize;
  const cells = rows.flat();
  const tiles = cells.flatMap((v, at) => (v ? [{ id: at + 1, v, at }] : []));
  return { size, cells, tiles, nextId: cells.length + 1, score: 0, moves: 0, state: 'play', reached: false, ...extra };
}

/** A random source that always picks the first empty cell and a 2 (addTile asks for the cell, then the value). */
const first = () => { let n = 0; return () => (n++ % 2 ? 0.5 : 0); };

test('merge: a new board has two tiles of 2 or 4 on every size', () => {
  for (const size of MERGE_SIZES) {
    const s = newMerge(size);
    assert.equal(s.cells.length, size * size);
    const filled = s.cells.filter((v) => v);
    assert.equal(filled.length, 2);
    for (const v of filled) assert.ok(v === 2 || v === 4);
    assert.equal(s.tiles.length, 2);
    for (const t of s.tiles) assert.equal(s.cells[t.at], t.v);
  }
});

test('merge: a line closes up and each pair joins once, nearest the edge first', () => {
  assert.deepEqual(slideLine([0, 2, 0, 2]).line, [4, 0, 0, 0]);
  assert.deepEqual(slideLine([2, 2, 2, 0]).line, [4, 2, 0, 0]);
  assert.deepEqual(slideLine([2, 2, 2, 2]), { line: [4, 4, 0, 0], gained: 8, joined: [0, 1] });
  assert.deepEqual(slideLine([4, 4, 8, 0, 0]).line, [8, 8, 0, 0, 0]);
  assert.deepEqual(slideLine([2, 4, 8, 16, 32, 64]).line, [2, 4, 8, 16, 32, 64]);
});

test('merge: lines list cells from the side the tiles slide toward', () => {
  assert.deepEqual(lines(4, 'left')[1], [4, 5, 6, 7]);
  assert.deepEqual(lines(4, 'right')[1], [7, 6, 5, 4]);
  assert.deepEqual(lines(4, 'up')[2], [2, 6, 10, 14]);
  assert.deepEqual(lines(4, 'down')[2], [14, 10, 6, 2]);
});

test('merge: a move slides, joins, scores and adds one tile; tile ids follow the tiles', () => {
  const s = board([[2, 0, 2, 0], [0, 4, 0, 0], [0, 0, 0, 0], [8, 0, 0, 8]]);
  const n = slide(s, 'right', first());
  assert.equal(n.score, 4 + 16);
  assert.equal(n.moves, 1);
  // Row 0 joins at the right edge, row 1 slides, row 3 joins; the new 2 lands on the first empty cell (0).
  assert.deepEqual(n.cells, [2, 0, 0, 4, 0, 0, 0, 4, 0, 0, 0, 0, 0, 0, 0, 16]);
  const live = n.tiles.filter((t) => !t.gone);
  assert.deepEqual(live.map((t) => [t.at, t.v]).sort((a, b) => a[0] - b[0]), [[0, 2], [3, 4], [7, 4], [15, 16]]);
  // The 4 that slid kept its id; the two 2s and the two 8s are gone onto their cells; joined and new tiles are born.
  assert.deepEqual(n.tiles.find((t) => t.id === 6), { id: 6, v: 4, at: 7 });
  assert.deepEqual(n.tiles.filter((t) => t.gone).map((t) => [t.id, t.at]).sort((a, b) => a[0] - b[0]), [[1, 3], [3, 3], [13, 15], [16, 15]]);
  assert.deepEqual(n.tiles.filter((t) => t.born).map((t) => [t.at, t.born]).sort((a, b) => a[0] - b[0]), [[0, 'spawn'], [3, 'merge'], [15, 'merge']]);
  // The next move drops the gone tiles and clears the marks.
  const m = slide(n, 'down', first());
  assert.ok(m.tiles.every((t) => !t.gone || m.tiles.some((u) => u.born === 'merge' && u.at === t.at)));
  for (const t of m.tiles.filter((x) => !x.gone)) assert.equal(m.cells[t.at], t.v);
  assert.equal(m.tiles.filter((t) => !t.gone).length, m.cells.filter((v) => v).length);
});

test('merge: a move that changes nothing returns the same state and adds no tile', () => {
  const s = board([[2, 4, 0, 0], [8, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]]);
  assert.equal(slide(s, 'left', first()), s);
  assert.equal(slide(s, 'up', first()), s);
  assert.notEqual(slide(s, 'right', first()), s);
});

test('merge: reaching the goal wins once; keep going plays on without winning again', () => {
  const g = MERGE_GOAL[4] / 2;
  const s = board([[g, g, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 2]]);
  const won = slide(s, 'left', first());
  assert.equal(won.state, 'won');
  assert.equal(won.reached, true);
  assert.equal(slide(won, 'right', first()), won);
  const on = keepGoing(settle(won));
  assert.equal(on.state, 'play');
  const again = slide(on, 'right', first());
  assert.equal(again.state, 'play');
});

test('merge: bigger boards aim higher', () => {
  assert.deepEqual(MERGE_GOAL, { 4: 2048, 5: 4096, 6: 8192 });
  const s = board([[1024, 1024, 0, 0, 0], [0, 0, 0, 0, 0], [0, 0, 0, 0, 0], [0, 0, 0, 0, 0], [0, 0, 0, 0, 0]]);
  assert.equal(slide(s, 'left', first()).state, 'play');
});

test('merge: a full board with no equal neighbours is over', () => {
  const stuck = [[2, 4, 2, 4], [4, 2, 4, 2], [2, 4, 2, 4], [4, 2, 4, 2]];
  assert.equal(isStuck(4, stuck.flat()), true);
  assert.equal(isStuck(4, [[2, 2, 2, 4], ...stuck.slice(1)].flat()), false);
  assert.equal(isStuck(4, [[2, 4, 2, 4], [4, 2, 4, 2], [2, 4, 2, 4], [4, 2, 4, 4]].flat()), false);
  // One move before the end: the last free cell fills with a tile that matches nothing.
  const s = board([[0, 2, 4, 8], [8, 16, 32, 64], [2, 4, 8, 16], [4, 8, 16, 32]]);
  const end = slide(s, 'left', () => 0.99);
  assert.equal(end.state, 'over');
  assert.equal(slide(end, 'right'), end);
});
