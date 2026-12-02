import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MIN_STEP_MS, newSnake, placeFood, step, stepMs, turn, type SnakeState } from '../web/src/lib/term/games/snake.ts';

const at = (s: SnakeState, i: number) => [i % s.w, Math.floor(i / s.w)];

test('snake: moves a cell per step and keeps its length', () => {
  let s = { ...newSnake(10, 6, 'normal', () => 0), food: 0 };
  const [hx, hy] = at(s, s.body[0]);
  s = step(s);
  assert.deepEqual(at(s, s.body[0]), [hx + 1, hy]);
  assert.equal(s.body.length, 3);
});

test('snake: turning back is ignored, two quick turns both count', () => {
  let s = { ...newSnake(10, 6, 'normal', () => 0), food: 0 };
  assert.equal(turn(s, 'left'), s, 'no U-turn into its own neck');
  s = turn(turn(s, 'up'), 'left');
  assert.deepEqual(s.queue, ['up', 'left']);
  const [hx, hy] = at(s, s.body[0]);
  s = step(step(s));
  assert.deepEqual(at(s, s.body[0]), [hx - 1, hy - 1]);
});

test('snake: eating grows it, scores by level, speeds it up and puts new food on a free cell', () => {
  const base = newSnake(10, 6, 'hard', () => 0);
  const ahead = base.body[0] + 1;
  let s = { ...base, food: ahead };
  s = step(s, () => 0.5);
  assert.equal(s.body.length, 4);
  assert.equal(s.score, 20);
  assert.equal(s.eaten, 1);
  assert.ok(!s.body.includes(s.food) && s.food >= 0);
  assert.ok(stepMs(s) < stepMs(base));
  assert.equal(stepMs({ level: 'hard', eaten: 1000 }), MIN_STEP_MS);
});

test('snake: walls end the game on normal and hard, easy wraps around', () => {
  const edge = (level: 'easy' | 'normal') => {
    const s = newSnake(6, 4, level, () => 0);
    const y = Math.floor(4 / 2);
    return { ...s, body: [y * 6 + 5, y * 6 + 4, y * 6 + 3], food: 0 };
  };
  assert.equal(step(edge('normal')).state, 'over');
  const wrapped = step(edge('easy'));
  assert.equal(wrapped.state, 'play');
  assert.deepEqual(at(wrapped, wrapped.body[0]), [0, 2]);
});

test('snake: running into its own body ends it, but the tail moving away is fine', () => {
  // A 2x2 loop: head at (1,1) moving up into (1,0), which is the tail and moves away this step.
  const loop: SnakeState = { ...newSnake(4, 4, 'normal', () => 0), body: [5, 4, 0, 1], dir: 'up', queue: [], food: 15 };
  assert.equal(step(loop).state, 'play');
  const longer: SnakeState = { ...loop, body: [5, 4, 0, 1, 2] };
  assert.equal(step(longer).state, 'over');
  assert.equal(placeFood({ w: 2, h: 1, body: [0, 1] }), -1);
});
