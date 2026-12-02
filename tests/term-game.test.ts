import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cellWidth, level, speedFactor, MAX_MISSES, multiplier, newGame, pace, pickWord, points, step, typeWord, WORDS } from '../web/src/lib/term/games/lang.ts';

/** A repeatable random source. */
function seq(...values: number[]): () => number {
  let i = 0;
  return () => values[i++ % values.length];
}

test('lang: words come in above the field and drop one row a second', () => {
  let s = step(newGame(), 10, 40, 0, seq(0.1, 0.2, 0.3));
  assert.equal(s.words.length, 1);
  assert.equal(s.words[0].y, -1);
  s = step(s, 10, 40, 1000, seq(0.1, 0.2, 0.3));
  assert.equal(s.words[0].y, 0);
  assert.ok(s.words[0].x >= 0 && s.words[0].x + cellWidth(s.words[0].text) <= 40);
});

test('lang: a word reaching the input line is a miss, and enough misses end the game', () => {
  let s = { ...newGame(), spawnIn: 99999, words: [{ id: 1, text: 'apple', x: 0, y: 8 }] };
  s = step(s, 10, 40, 0);
  assert.equal(s.misses, 0);
  s = step(s, 10, 40, 1000);
  assert.equal(s.misses, 1);
  assert.equal(s.words.length, 0);
  assert.equal(s.missed[0].text, 'apple');
  s = { ...s, misses: MAX_MISSES - 1, words: [{ id: 2, text: 'river', x: 0, y: 9 }] };
  s = step(s, 10, 40, 2000);
  assert.equal(s.over, true);
  assert.equal(step(s, 10, 40, 3000), s, 'nothing moves after the end');
});

test('lang: typing pops the lowest matching word for points; English ignores case', () => {
  const s = { ...newGame(), words: [{ id: 1, text: 'Apple', x: 0, y: 2 }, { id: 2, text: 'apple', x: 5, y: 6 }, { id: 3, text: '고양이', x: 9, y: 1 }] };
  const a = typeWord(s, ' APPLE ', 100);
  assert.equal(a.hit, true);
  assert.deepEqual(a.state.words.map((w) => w.id), [1, 3]);
  assert.equal(a.state.score, points('apple'));
  assert.equal(a.state.pops[0].id, 2);
  const b = typeWord(a.state, '고양이', 200);
  assert.equal(b.hit, true);
  assert.equal(b.state.score, points('apple') + points('고양이'));
  assert.equal(typeWord(b.state, 'banana', 300).hit, false);
  // A word still above the field cannot be typed yet.
  assert.equal(typeWord({ ...newGame(), words: [{ id: 9, text: 'comet', x: 0, y: -1 }] }, 'comet', 0).hit, false);
});

test('lang: widths, points, pace and word picking', () => {
  assert.equal(cellWidth('abc'), 3);
  assert.equal(cellWidth('사과'), 4);
  assert.ok(points('고양이') > points('cat'));
  assert.ok(WORDS.ko.length > 50 && WORDS.en.length > 50);
  const w = pickWord(['apple'], seq(0.9, 0));
  assert.ok(w !== 'apple');
});

test('lang: difficulty sets the pace and the points; auto speeds up by level', () => {
  assert.deepEqual(pace('easy', 0), { fallMs: 1000, spawnMs: 3000 });
  assert.ok(pace('normal', 0).fallMs < pace('easy', 0).fallMs);
  assert.ok(pace('hard', 0).fallMs < pace('normal', 0).fallMs && pace('hard', 0).spawnMs < pace('normal', 0).spawnMs);
  assert.deepEqual(pace('auto', 0), pace('easy', 0));
  assert.equal(level(0), 1);
  assert.equal(level(320), 3);
  assert.ok(pace('auto', 1000).fallMs < pace('auto', 0).fallMs);
  assert.ok(pace('auto', 1e6).fallMs >= 350 && pace('auto', 1e6).spawnMs >= 900);
  assert.equal(multiplier('hard', 0), 2);
  const hard = typeWord({ ...newGame('hard'), words: [{ id: 1, text: 'cat', x: 0, y: 1 }] }, 'cat', 0);
  assert.equal(hard.state.score, points('cat') * 2);
  // A new word every spawnMs of play: easy spawns again after 3 steps of 1000 ms.
  let s = newGame('easy');
  s = step(s, 30, 40, 0, seq(0.3));
  const first = s.words.length;
  s = step(s, 30, 40, 0, seq(0.6));
  s = step(s, 30, 40, 0, seq(0.6));
  assert.equal(s.words.length, first);
  s = step(s, 30, 40, 0, seq(0.9));
  assert.equal(s.words.length, first + 1);
});

test('lang: the higher the word when shot, the more it pays', () => {
  assert.equal(speedFactor(0, 21), 2);
  assert.equal(speedFactor(20, 21), 0.5);
  assert.equal(speedFactor(5, 0), 1);
  const word = (y: number) => typeWord({ ...newGame(), words: [{ id: 1, text: 'river', x: 0, y }] }, 'river', 0, 21).state.score;
  assert.ok(word(0) > word(10) && word(10) > word(20));
  assert.equal(word(0), points('river') * 2);
});
