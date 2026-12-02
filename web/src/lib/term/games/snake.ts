/**
 * "snake": steer a growing snake to the food (`game snake`, terminal mode). Pure rules, no DOM or timers.
 *
 * The snake moves one cell per step in its direction; turning back on itself is ignored. Eating food grows it by one
 * and speeds it up a little. Easy wraps around the edges; normal and hard end the game at a wall. Running into its own
 * body always ends it. Filling the whole board wins.
 */

export const SNAKE_LEVELS = ['easy', 'normal', 'hard'] as const;
export type SnakeLevel = (typeof SNAKE_LEVELS)[number];

export type SnakeDir = 'up' | 'down' | 'left' | 'right';

const BASE_MS: Record<SnakeLevel, number> = { easy: 170, normal: 120, hard: 80 };
const MULT: Record<SnakeLevel, number> = { easy: 1, normal: 1.5, hard: 2 };
export const MIN_STEP_MS = 50;

export interface SnakeState {
  level: SnakeLevel;
  w: number;
  h: number;
  /** Cell indices, head first. */
  body: number[];
  dir: SnakeDir;
  /** Turns pressed since the last step (up to two), so quick double turns are not lost. */
  queue: SnakeDir[];
  food: number;
  eaten: number;
  score: number;
  state: 'play' | 'over' | 'won';
}

const OPPOSITE: Record<SnakeDir, SnakeDir> = { up: 'down', down: 'up', left: 'right', right: 'left' };

/** A snake of 3 in the middle heading right, and the first food. */
export function newSnake(w: number, h: number, level: SnakeLevel, rng: () => number = Math.random): SnakeState {
  const y = Math.floor(h / 2), x = Math.floor(w / 2);
  const body = [y * w + x, y * w + x - 1, y * w + x - 2];
  const s: SnakeState = { level, w, h, body, dir: 'right', queue: [], food: -1, eaten: 0, score: 0, state: 'play' };
  return { ...s, food: placeFood(s, rng) };
}

/** A random free cell, or -1 when the board is full. */
export function placeFood(s: Pick<SnakeState, 'w' | 'h' | 'body'>, rng: () => number = Math.random): number {
  const taken = new Set(s.body);
  const free: number[] = [];
  for (let i = 0; i < s.w * s.h; i++) if (!taken.has(i)) free.push(i);
  return free.length ? free[Math.floor(rng() * free.length)] : -1;
}

/** Queues a turn; a turn straight back (or the same way) is ignored. */
export function turn(s: SnakeState, dir: SnakeDir): SnakeState {
  const last = s.queue[s.queue.length - 1] ?? s.dir;
  if (dir === last || dir === OPPOSITE[last] || s.queue.length >= 2 || s.state !== 'play') return s;
  return { ...s, queue: [...s.queue, dir] };
}

/** Time per step: the level's base, 2 ms faster for every food, never under MIN_STEP_MS. */
export function stepMs(s: Pick<SnakeState, 'level' | 'eaten'>): number {
  return Math.max(MIN_STEP_MS, BASE_MS[s.level] - s.eaten * 2);
}

export function step(s: SnakeState, rng: () => number = Math.random): SnakeState {
  if (s.state !== 'play') return s;
  const [next, ...queue] = s.queue;
  const dir = next ?? s.dir;
  const head = s.body[0];
  let x = head % s.w, y = Math.floor(head / s.w);
  if (dir === 'up') y--; else if (dir === 'down') y++; else if (dir === 'left') x--; else x++;
  if (x < 0 || y < 0 || x >= s.w || y >= s.h) {
    if (s.level !== 'easy') return { ...s, dir, queue, state: 'over' };
    x = (x + s.w) % s.w; y = (y + s.h) % s.h;
  }
  const cell = y * s.w + x;
  const eats = cell === s.food;
  // The tail moves out of the way this step unless the snake grows.
  const body = eats ? s.body : s.body.slice(0, -1);
  if (body.includes(cell)) return { ...s, dir, queue, state: 'over' };
  const grown = [cell, ...body];
  if (!eats) return { ...s, dir, queue, body: grown };
  const eaten = s.eaten + 1;
  const food = placeFood({ w: s.w, h: s.h, body: grown }, rng);
  return {
    ...s, dir, queue, body: grown, food, eaten,
    score: s.score + Math.round(10 * MULT[s.level]),
    state: food < 0 ? 'won' : 'play',
  };
}
