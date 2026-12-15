import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  autoTarget, canDeal, deal, dealsLeft, hint, isRun, move, newSpider, runStart, START_SCORE, type Card, type SpiderState,
} from '../web/src/lib/term/games/spider.ts';

const up = (rank: number, suit = 0): Card => ({ rank, suit, up: true });
const down = (rank: number, suit = 0): Card => ({ rank, suit, up: false });

/** A table with the given columns (padded to 10 with single face-up cards that fit nothing useful). */
function table(cols: Card[][], stock: Card[] = []): SpiderState {
  const all = [...cols];
  while (all.length < 10) all.push([up(1, 3)]);
  return { level: 'hard', cols: all, stock, done: [], score: START_SCORE, moves: 0, won: false };
}

test('spider: a new game deals 54 cards (6 on the first four columns, 5 on the rest) and keeps 50 in the stock', () => {
  for (const level of ['easy', 'normal', 'hard'] as const) {
    const s = newSpider(level);
    assert.deepEqual(s.cols.map((c) => c.length), [6, 6, 6, 6, 5, 5, 5, 5, 5, 5]);
    assert.equal(s.stock.length, 50);
    assert.equal(dealsLeft(s), 5);
    for (const c of s.cols) assert.deepEqual(c.map((x) => x.up), c.map((_, i) => i === c.length - 1));
    const every = [...s.cols.flat(), ...s.stock];
    const suits = new Set(every.map((c) => c.suit));
    assert.equal(suits.size, { easy: 1, normal: 2, hard: 4 }[level]);
    for (let r = 1; r <= 13; r++) assert.equal(every.filter((c) => c.rank === r).length, 8);
  }
});

test('spider: only a one-suit run counting down moves, onto one rank higher or an empty column', () => {
  const s = table([[down(2), up(9), up(8), up(7)], [up(8, 1)], [up(10, 2)], []]);
  assert.equal(runStart(s, 0), 1);
  assert.ok(isRun(s, 0, 1));
  assert.equal(isRun(s, 0, 0), false, 'a face-down card is not part of a run');
  assert.equal(move(s, { from: 0, row: 1, to: 1 }), null, '9 does not go on 8');
  const onto10 = move(s, { from: 0, row: 1, to: 2 })!;
  assert.deepEqual(onto10.cols[2].map((c) => c.rank), [10, 9, 8, 7]);
  assert.deepEqual(onto10.cols[0], [up(2)], 'the card under the run turns over');
  assert.equal(onto10.score, START_SCORE - 1);
  assert.equal(onto10.moves, 1);
  const intoEmpty = move(s, { from: 0, row: 3, to: 3 })!;
  assert.deepEqual(intoEmpty.cols[3], [up(7)]);
  // Mixed suits do not move together.
  const mixed = table([[up(9), up(8, 1)], [up(10)]]);
  assert.equal(isRun(mixed, 0, 0), false);
  assert.equal(move(mixed, { from: 0, row: 0, to: 1 }), null);
  assert.ok(move(mixed, { from: 0, row: 1, to: 1 }) === null, '8 does not go on 10');
});

test('spider: a whole King-to-Ace run of one suit leaves the table and scores 100', () => {
  const kingToTwo = Array.from({ length: 12 }, (_, i) => up(13 - i));
  const s = table([[down(5, 2), ...kingToTwo], [up(1)]]);
  const next = move(s, { from: 1, row: 0, to: 0 })!;
  assert.deepEqual(next.done, [0]);
  assert.deepEqual(next.cols[0], [up(5, 2)], 'the run is gone and the card under it turns over');
  assert.equal(next.score, START_SCORE - 1 + 100);
  assert.equal(next.won, false);
  const last = { ...s, done: [0, 0, 0, 0, 0, 0, 0] };
  assert.equal(move(last, { from: 1, row: 0, to: 0 })!.won, true);
});

test('spider: dealing puts a face-up card on every column, never with a column empty', () => {
  const stock = Array.from({ length: 20 }, (_, i) => down((i % 13) + 1));
  const s = table([[up(5)]], stock);
  assert.ok(canDeal(s));
  const d = deal(s)!;
  assert.equal(d.stock.length, 10);
  for (const c of d.cols) { assert.equal(c.length, 2); assert.ok(c[1].up); }
  assert.equal(dealsLeft(d), 1);
  const gap = table([[up(5)], []], stock);
  assert.equal(canDeal(gap), false);
  assert.equal(deal(gap), null);
  assert.equal(deal(table([[up(5)]], [])), null, 'empty stock');
});

test('spider: hints prefer same suit and turning cards over; auto move picks the same suit first', () => {
  const s = table([[down(4), up(7, 1)], [up(8, 0)], [up(8, 1)]]);
  assert.deepEqual(hint(s), { from: 0, row: 1, to: 2 });
  assert.equal(autoTarget(s, 0, 1), 2);
  // A run already on a card one higher is not shuffled to another suit.
  const seated = table([[up(8, 1), up(7, 0)], [up(8, 2)]]);
  assert.equal(hint(seated), null);
  // A lone card heading its column never goes into an empty column.
  assert.equal(autoTarget(table([[up(7)], []]), 0, 0), null);
});

test('spider: a played-out game with a fixed shuffle stays consistent', () => {
  let r = 7;
  const rng = () => { r = (r * 9301 + 49297) % 233280; return r / 233280; };
  let s = newSpider('easy', rng);
  for (let i = 0; i < 400 && !s.won; i++) {
    const h = hint(s);
    const next = h ? move(s, h) : deal(s);
    if (!next) break;
    s = next;
    assert.equal(s.cols.flat().length + s.stock.length + s.done.length * 13, 104);
  }
});
