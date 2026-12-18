/**
 * "block": bounce a ball off a paddle into rows of bricks (`game block`, terminal mode). Pure rules, no DOM or timers.
 *
 * The field is measured in text cells: x in columns (0..w), y in rows (0..h). A text cell is about twice as tall as
 * it is wide, so a velocity is built from an angle and a speed in columns per second with its vertical part scaled by
 * ASPECT; the ball then looks equally fast in every direction.
 *
 * Physics: the ball moves in small sub-steps (never more than MAX_STEP cells), one axis at a time, so it cannot tunnel
 * through a brick and a corner hit turns it on the axis it came in on. Walls and bricks mirror the velocity. The paddle
 * does not mirror: where the ball lands on it sets the new angle (centre straight up, the ends up to MAX_ANGLE off
 * vertical) and a moving paddle pushes the angle further its way. Every brick hit makes the ball a little faster.
 */

export const BLOCK_LEVELS = ['easy', 'normal', 'hard'] as const;
export type BlockLevel = (typeof BLOCK_LEVELS)[number];

/** Row height over column width of a text cell, inverted: vertical cells per horizontal cell of the same length. */
export const ASPECT = 0.5;
/** Steepest bounce off the paddle, from vertical (radians). */
export const MAX_ANGLE = (60 * Math.PI) / 180;
/** Extra angle a paddle moving at full speed gives the ball. */
const SPIN_ANGLE = (15 * Math.PI) / 180;
/** Columns a brick takes. */
export const BRICK_W = 4;
/** First brick row (rows 0-1 stay empty so the ball can run along the top). */
export const BRICK_TOP = 2;
/** The ball's half size in cells: it bounces when its edge, not its centre, meets something. */
export const BALL_RX = 0.5;
export const BALL_RY = 0.5;
/** Longest move in one sub-step (cells). */
const MAX_STEP = 0.25;
export const LIVES = 3;

const PADDLE_W: Record<BlockLevel, number> = { easy: 12, normal: 9, hard: 7 };
/** Ball speed at the start of stage 1, columns per second. */
const BASE_SPEED: Record<BlockLevel, number> = { easy: 16, normal: 21, hard: 26 };
const MULT: Record<BlockLevel, number> = { easy: 1, normal: 1.5, hard: 2 };
/** Paddle speed when steered with the keys, columns per second. */
export const PADDLE_SPEED = 48;

export interface Ball { x: number; y: number; vx: number; vy: number }

export interface BlockState {
  level: BlockLevel;
  /** Field size in cells; w is a whole number of bricks. */
  w: number;
  h: number;
  /** Bricks per row and brick rows. */
  cols: number;
  rows: number;
  /** Hit points per brick (row-major, cols x rows); 0 is gone. */
  bricks: number[];
  /** Paddle centre and width (columns); vx is how fast it moved over the last step. */
  paddle: { x: number; w: number; vx: number };
  /** Paddle x at the end of the last step: a mouse move in between counts toward the paddle's speed. */
  paddleFrom?: number;
  ball: Ball;
  /** The ball rests on the paddle until launched. */
  serving: boolean;
  lives: number;
  score: number;
  stage: number;
  /** Bricks hit this stage (the speed-up counts them). */
  hits: number;
  /** Game clock in seconds, and the bricks that broke lately (for a short fade). */
  time: number;
  broken: { i: number; at: number }[];
  state: 'play' | 'over';
}

/** The paddle's top edge: the row the paddle is drawn on. */
export const paddleY = (s: Pick<BlockState, 'h'>) => s.h - 1;

/** Ball speed for a stage and hit count: 2% per hit up to 25 hits, 8% per stage, never above 2.2x the base. */
export function ballSpeed(level: BlockLevel, stage: number, hits: number): number {
  const f = (1 + 0.02 * Math.min(hits, 25)) * (1 + 0.08 * (stage - 1));
  return BASE_SPEED[level] * Math.min(2.2, f);
}

/** The velocity for an angle from vertical (positive leans right), going up. */
export function velocity(angle: number, speed: number): { vx: number; vy: number } {
  return { vx: Math.sin(angle) * speed, vy: -Math.cos(angle) * speed * ASPECT };
}

/** The ball's speed in columns per second, whatever its direction. */
export const speedOf = (b: Pick<Ball, 'vx' | 'vy'>) => Math.hypot(b.vx, b.vy / ASPECT);

/** The bounce angle for a ball meeting the paddle at x: offset from the centre, plus the paddle's own motion. */
export function paddleAngle(paddle: BlockState['paddle'], x: number): number {
  const u = Math.max(-1, Math.min(1, (x - paddle.x) / (paddle.w / 2)));
  const spin = Math.max(-1, Math.min(1, paddle.vx / PADDLE_SPEED)) * SPIN_ANGLE;
  return Math.max(-MAX_ANGLE, Math.min(MAX_ANGLE, u * MAX_ANGLE + spin));
}

/** Brick rows for a stage: 4, one more each stage, at most 8 and never closer than 8 rows to the paddle. */
export function brickRows(stage: number, h: number): number {
  return Math.max(1, Math.min(4 + stage - 1, 8, h - BRICK_TOP - 8));
}

/** A fresh wall: the top rows take two hits (normal: one row, hard: two, one more from stage 3). */
export function buildBricks(level: BlockLevel, stage: number, cols: number, rows: number): number[] {
  const tough = Math.min(rows - 1, (level === 'easy' ? 0 : level === 'normal' ? 1 : 2) + (stage >= 3 ? 1 : 0));
  return Array.from({ length: cols * rows }, (_, i) => (Math.floor(i / cols) < tough ? 2 : 1));
}

/** Puts the ball back on the paddle. */
function serve(s: BlockState): BlockState {
  return { ...s, serving: true, ball: { x: s.paddle.x, y: paddleY(s) - BALL_RY, vx: 0, vy: 0 } };
}

/** A new game on a field of about w x h cells (w is cut to whole bricks). */
export function newBlock(w: number, h: number, level: BlockLevel): BlockState {
  const cols = Math.max(4, Math.floor(w / BRICK_W));
  const fw = cols * BRICK_W;
  const fh = Math.max(14, h);
  const rows = brickRows(1, fh);
  const pw = Math.min(PADDLE_W[level], Math.floor(fw / 3));
  return serve({
    level, w: fw, h: fh, cols, rows, bricks: buildBricks(level, 1, cols, rows),
    paddle: { x: fw / 2, w: pw, vx: 0 }, ball: { x: 0, y: 0, vx: 0, vy: 0 },
    serving: true, lives: LIVES, score: 0, stage: 1, hits: 0, time: 0, broken: [], state: 'play',
  });
}

/** Moves the paddle centre to x (a mouse), kept inside the field. The next step works out how fast it went. */
export function movePaddle(s: BlockState, x: number): BlockState {
  if (s.state !== 'play') return s;
  const half = s.paddle.w / 2;
  const px = Math.max(half, Math.min(s.w - half, x));
  return { ...s, paddle: { ...s.paddle, x: px }, ball: s.serving ? { ...s.ball, x: px } : s.ball };
}

/** Sends a resting ball off the paddle: straight up leaning the way the paddle moves (or a little to one side). */
export function launch(s: BlockState, rng: () => number = Math.random): BlockState {
  if (!s.serving || s.state !== 'play') return s;
  const lean = s.paddle.vx !== 0 ? Math.sign(s.paddle.vx) : rng() < 0.5 ? -1 : 1;
  const angle = lean * (20 * Math.PI / 180 + Math.min(1, Math.abs(s.paddle.vx) / PADDLE_SPEED) * SPIN_ANGLE);
  return { ...s, serving: false, ball: { x: s.paddle.x, y: paddleY(s) - BALL_RY, ...velocity(angle, ballSpeed(s.level, s.stage, s.hits)) } };
}

/** The brick under a point, or -1. */
export function brickAt(s: Pick<BlockState, 'cols' | 'rows' | 'bricks'>, x: number, y: number): number {
  const r = Math.floor(y) - BRICK_TOP, c = Math.floor(x / BRICK_W);
  if (r < 0 || r >= s.rows || c < 0 || c >= s.cols) return -1;
  const i = r * s.cols + c;
  return s.bricks[i] > 0 ? i : -1;
}

/** Points for a brick: higher rows pay more, by level. */
export function brickPoints(level: BlockLevel, row: number, rows: number): number {
  return Math.round((10 + 5 * (rows - 1 - row)) * MULT[level]);
}

/**
 * Advances the game by dt seconds. dir steers the paddle with the keys (-1 left, 1 right, 0 still). A ball that
 * falls past the paddle costs a life; the last one ends the game. Clearing the wall starts the next stage with a
 * bonus, a taller wall and a faster ball.
 */
export function step(s: BlockState, dt: number, dir: -1 | 0 | 1 = 0): BlockState {
  if (s.state !== 'play' || dt <= 0) return s;
  const half = s.paddle.w / 2;
  const fromX = s.paddle.x;
  const px = Math.max(half, Math.min(s.w - half, fromX + dir * PADDLE_SPEED * dt));
  const paddle = { ...s.paddle, x: px, vx: (px - (s.paddleFrom ?? fromX)) / dt };
  const time = s.time + dt;
  const broken = s.broken.filter((b) => time - b.at < 0.3);
  let next: BlockState = { ...s, paddle, time, broken, paddleFrom: px };
  if (s.serving) return { ...next, ball: { ...next.ball, x: px } };

  let { x, y, vx, vy } = s.ball;
  let bricks = s.bricks, hits = s.hits, score = s.score;
  const py = paddleY(s);
  const n = Math.max(1, Math.ceil(Math.max(Math.abs(vx), Math.abs(vy)) * dt / MAX_STEP));
  const h = dt / n;
  const hit = (i: number) => {
    if (bricks === s.bricks) bricks = [...s.bricks];
    bricks[i]--;
    hits++;
    if (bricks[i] === 0) { score += brickPoints(s.level, Math.floor(i / s.cols), s.rows); broken.push({ i, at: time }); }
    // Keep the direction, pick up the new speed.
    const k = ballSpeed(s.level, s.stage, hits) / speedOf({ vx, vy });
    vx *= k; vy *= k;
  };

  for (let k = 0; k < n; k++) {
    // Across: walls, then the brick the ball's leading edge runs into.
    let nx = x + vx * h;
    if (nx - BALL_RX < 0) { nx = 2 * BALL_RX - nx; vx = Math.abs(vx); }
    else if (nx + BALL_RX > s.w) { nx = 2 * (s.w - BALL_RX) - nx; vx = -Math.abs(vx); }
    else {
      const i = brickAt({ cols: s.cols, rows: s.rows, bricks }, nx + Math.sign(vx) * BALL_RX, y);
      if (i >= 0) { hit(i); vx = -vx; nx = x; }
    }
    x = nx;

    // Down or up: the ceiling, a brick, the paddle's top, or out at the bottom.
    let ny = y + vy * h;
    if (ny - BALL_RY < 0) { ny = 2 * BALL_RY - ny; vy = Math.abs(vy); }
    else {
      const i = brickAt({ cols: s.cols, rows: s.rows, bricks }, x, ny + Math.sign(vy) * BALL_RY);
      if (i >= 0) { hit(i); vy = -vy; ny = y; }
      else if (vy > 0 && y + BALL_RY <= py && ny + BALL_RY >= py && Math.abs(x - px) <= half + BALL_RX) {
        const v = velocity(paddleAngle(paddle, x), speedOf({ vx, vy }));
        vx = v.vx; vy = v.vy;
        ny = py - BALL_RY;
      }
    }
    y = ny;
    if (y - BALL_RY > s.h) break;
  }

  next = { ...next, bricks, hits, score, broken, ball: { x, y, vx, vy } };
  if (y - BALL_RY > s.h) {
    const lives = s.lives - 1;
    return lives <= 0 ? { ...next, lives: 0, state: 'over' } : serve({ ...next, lives });
  }
  if (bricks.every((b) => b === 0)) {
    const stage = s.stage + 1;
    const rows = brickRows(stage, s.h);
    return serve({ ...next, stage, rows, hits: 0, score: score + Math.round(100 * s.stage * MULT[s.level]), bricks: buildBricks(s.level, stage, s.cols, rows), broken: [] });
  }
  return next;
}
