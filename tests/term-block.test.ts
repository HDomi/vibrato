import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ASPECT, BALL_RY, BRICK_TOP, BRICK_W, LIVES, MAX_ANGLE, ballSpeed, brickAt, launch, movePaddle, newBlock, paddleAngle, paddleY, speedOf, step,
  type BlockState,
} from '../web/src/lib/term/games/block.ts';

/** A field with no bricks in the way: only the top-left one stays, so the wall does not count as cleared. */
const empty = (s: BlockState): BlockState => ({ ...s, bricks: s.bricks.map((_, i) => (i === 0 ? 1 : 0)) });
const close = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test('block: the field is whole bricks, the ball waits on the paddle and follows it', () => {
  let s = newBlock(61, 20, 'normal');
  assert.equal(s.w % BRICK_W, 0);
  assert.equal(s.bricks.length, s.cols * s.rows);
  assert.ok(s.serving);
  s = step(s, 0.1, 1);
  assert.ok(s.paddle.x > s.w / 2);
  close(s.ball.x, s.paddle.x);
  s = movePaddle(s, -50);
  assert.equal(s.paddle.x, s.paddle.w / 2, 'kept inside the field');
});

test('block: launch sends the ball up at the level speed, leaning the way the paddle moves', () => {
  let s = step(newBlock(60, 20, 'easy'), 0.05, -1);
  s = launch(s);
  assert.ok(!s.serving);
  assert.ok(s.ball.vy < 0 && s.ball.vx < 0);
  close(speedOf(s.ball), ballSpeed('easy', 1, 0));
});

test('block: walls mirror the ball and keep its speed', () => {
  const s0 = empty(newBlock(40, 20, 'easy'));
  let s: BlockState = { ...s0, serving: false, ball: { x: 1, y: 10, vx: -10, vy: -2 } };
  s = step(s, 0.1);
  assert.ok(s.ball.vx > 0, 'bounced off the left wall');
  assert.ok(s.ball.x >= 0.5);
  s = { ...s, ball: { x: 20, y: 1, vx: 0, vy: -10 } };
  s = step(s, 0.1);
  assert.ok(s.ball.vy > 0, 'bounced off the ceiling');
  close(speedOf(s.ball), 10 / ASPECT);
});

test('block: where the ball meets the paddle sets the angle; a moving paddle bends it', () => {
  const p = { x: 20, w: 10, vx: 0 };
  close(paddleAngle(p, 20), 0);
  close(paddleAngle(p, 25), MAX_ANGLE);
  close(paddleAngle(p, 15), -MAX_ANGLE);
  assert.ok(paddleAngle(p, 22) > 0 && paddleAngle(p, 22) < MAX_ANGLE);
  assert.ok(paddleAngle({ ...p, vx: 40 }, 20) > 0, 'moving right pushes it right');
  close(paddleAngle({ ...p, vx: 1000 }, 25), MAX_ANGLE, 1e-9);

  // A ball dropping onto the right half of a still paddle goes back up leaning right.
  const s0 = empty(newBlock(40, 20, 'easy'));
  const py = paddleY(s0);
  let s: BlockState = { ...s0, serving: false, paddleFrom: s0.paddle.x, ball: { x: s0.paddle.x + 3, y: py - 1, vx: 0, vy: 6 } };
  s = step(s, 0.2);
  assert.ok(s.ball.vy < 0, 'bounced up');
  assert.ok(s.ball.vx > 0, 'leaning right');
  assert.ok(s.ball.y <= py - BALL_RY + 1e-9);
});

test('block: a brick hit breaks it, scores, mirrors the ball and speeds it up; [##] takes two', () => {
  const s0 = empty(newBlock(40, 20, 'normal'));
  const bricks = [...s0.bricks];
  const below = (s0.rows - 1) * s0.cols + 2;
  bricks[below] = 2;
  const x = 2 * BRICK_W + 2, y = BRICK_TOP + s0.rows + 1;
  let s: BlockState = { ...s0, bricks, serving: false, ball: { x, y, vx: 0, vy: -10 } };
  s = step(s, 0.2);
  assert.equal(s.bricks[below], 1);
  assert.equal(s.score, 0);
  assert.ok(s.ball.vy > 0);
  assert.ok(speedOf(s.ball) > 10 / ASPECT);
  assert.equal(brickAt(s, x, BRICK_TOP + s.rows - 1), below);
  s = { ...s, ball: { x, y, vx: 0, vy: -10 } };
  s = step(s, 0.2);
  assert.equal(s.bricks[below], 0);
  assert.ok(s.score > 0);
  assert.equal(s.broken[0].i, below);
});

test('block: the ball never tunnels through a brick, however long the step', () => {
  const s0 = empty(newBlock(40, 20, 'hard'));
  const bricks = s0.bricks.map((_, i) => (i >= (s0.rows - 1) * s0.cols ? 1 : 0));
  const count = (b: number[]) => b.filter((v) => v > 0).length;
  let s: BlockState = { ...s0, bricks, serving: false, ball: { x: 10, y: 18, vx: 0, vy: -500 } };
  s = step(s, 0.05);
  assert.ok(s.ball.y > BRICK_TOP + s.rows - 1, 'still below the bottom row');
  assert.equal(count(s.bricks), count(bricks) - 1, 'exactly the first brick in the way broke');
});

test('block: missing the paddle costs a ball, the last one ends the game', () => {
  const s0 = empty(newBlock(40, 20, 'easy'));
  const drop = (s: BlockState) => step({ ...s, serving: false, paddle: { ...s.paddle, x: 5 }, ball: { x: 35, y: s.h - 0.5, vx: 0, vy: 10 } }, 0.2);
  let s = drop(s0);
  assert.equal(s.lives, LIVES - 1);
  assert.ok(s.serving);
  s = drop({ ...s, lives: 1 });
  assert.equal(s.state, 'over');
});

test('block: clearing the wall starts the next stage with a bonus and a faster ball', () => {
  const s0 = newBlock(40, 24, 'easy');
  const bricks = s0.bricks.map(() => 0);
  const last = (s0.rows - 1) * s0.cols;
  bricks[last] = 1;
  let s: BlockState = { ...s0, bricks, serving: false, ball: { x: 2, y: BRICK_TOP + s0.rows + 1, vx: 0, vy: -10 } };
  s = step(s, 0.2);
  assert.equal(s.stage, 2);
  assert.ok(s.serving);
  assert.ok(s.rows >= s0.rows);
  assert.ok(s.bricks.every((b) => b > 0));
  assert.ok(s.score >= 100);
  assert.ok(ballSpeed('easy', 2, 0) > ballSpeed('easy', 1, 0));
});

test('block: a long auto-played game keeps the ball inside the field and the speed steady between hits', () => {
  let seed = 7;
  const rng = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  let s = launch(newBlock(60, 24, 'normal'), rng);
  for (let i = 0; i < 60 * 120 && s.state === 'play'; i++) {
    s = movePaddle(s, s.ball.x + (rng() * 2 - 1) * 3);
    const before = s;
    s = step(s, 1 / 60);
    if (s.serving) { s = launch(s, rng); continue; }
    assert.ok(s.ball.x >= 0.5 - 1e-9 && s.ball.x <= s.w - 0.5 + 1e-9, `x ${s.ball.x}`);
    assert.ok(s.ball.y >= 0.5 - 1e-9, `y ${s.ball.y}`);
    if (s.hits === before.hits && s.stage === before.stage) close(speedOf(s.ball), speedOf(before.ball), 1e-6);
  }
  assert.ok(s.score > 0);
});
