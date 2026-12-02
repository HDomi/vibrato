import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chord, flagsLeft, layMines, MINE_SIZES, neighbours, newMines, open, reveal, toggleFlag, type MineState } from '../web/src/lib/term/games/mine.ts';

/** A board with mines exactly at `at` (counts filled in). */
function board(w: number, h: number, at: number[]): MineState {
  const s = { ...newMines('easy'), w, h, mines: at.length, cells: Array.from({ length: w * h }, () => ({ mine: false, open: false, flag: false, n: 0 })) };
  const cells = s.cells.map((c, i) => ({ ...c, mine: at.includes(i) }));
  for (let i = 0; i < cells.length; i++) cells[i].n = neighbours(s, i).filter((k) => cells[k].mine).length;
  return { ...s, cells, laid: true };
}

test('mine: the first cell opened and its neighbours are never mines', () => {
  for (let seed = 0; seed < 20; seed++) {
    let r = seed;
    const rng = () => { r = (r * 9301 + 49297) % 233280; return r / 233280; };
    const s = open(newMines('easy'), 40, rng);
    assert.equal(s.state === 'lost', false);
    assert.equal(s.cells.filter((c) => c.mine).length, MINE_SIZES.easy.mines);
    for (const k of [40, ...neighbours(s, 40)]) assert.equal(s.cells[k].mine, false);
    assert.ok(s.cells[40].open && s.cells[40].n === 0);
  }
});

test('mine: a 0 opens its whole empty area up to the numbers', () => {
  // 4x3, one mine in the top-right corner.
  const s = open(board(4, 3, [3]), 8);
  assert.equal(s.cells.filter((c) => c.open).length, 11);
  assert.equal(s.state, 'won');
  assert.equal(s.cells[2].n, 1);
});

test('mine: opening a mine loses and shows every mine; flags block opening', () => {
  let s = board(3, 3, [0, 8]);
  s = toggleFlag(s, 4);
  assert.equal(open(s, 4).cells[4].open, false, 'a flagged cell stays shut');
  assert.equal(flagsLeft(s), 1);
  s = toggleFlag(s, 4);
  const lost = open(s, 0);
  assert.equal(lost.state, 'lost');
  assert.equal(lost.boom, 0);
  assert.ok(lost.cells[8].open);
  assert.equal(open(lost, 4), lost, 'nothing happens after the end');
});

test('mine: a number whose flags match opens its other neighbours', () => {
  // Row 0 mines at 0; open 1 (n = 1), flag 0, chord on 1 opens 2, 4, 5, 6 ... and wins.
  let s = board(3, 3, [0]);
  s = open(s, 1);
  assert.equal(s.cells[1].n, 1);
  assert.equal(chord(s, 1), s, 'no flag yet: nothing');
  s = toggleFlag(s, 0);
  s = reveal(s, 1);
  assert.equal(s.state, 'won');
  // A wrong flag makes the chord open the real mine.
  let w = board(3, 3, [0]);
  w = open(w, 1);
  w = toggleFlag(w, 3);
  assert.equal(chord(w, 1).state, 'lost');
});

test('mine: laying keeps the count even on a crowded board', () => {
  const s = layMines({ ...newMines('easy'), w: 3, h: 3, mines: 8, cells: Array.from({ length: 9 }, () => ({ mine: false, open: false, flag: false, n: 0 })) }, 4, () => 0.5);
  assert.equal(s.cells.filter((c) => c.mine).length, 8);
  assert.equal(s.cells[4].mine, false);
});
