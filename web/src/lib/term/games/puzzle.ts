/**
 * "puzzle": the sliding number puzzle (`game puzzle`, terminal mode). Pure rules, no DOM or timers.
 *
 * The board holds the numbers 1..n*n-1 and one empty cell. A tile next to the empty cell slides into it; the goal is
 * the numbers in reading order with the empty cell last. Stage 1 is 3x3, stage 2 4x4, stage 3 5x5. A new board is a
 * random arrangement that can be solved (half of all arrangements cannot) and is not already solved.
 *
 * The ranking keeps the fastest clear times of each stage (fewer moves break a tie).
 */

export const PUZZLE_SIZES = [3, 4, 5] as const;
export type PuzzleSize = (typeof PUZZLE_SIZES)[number];

/** The way a tile moves: 'left' slides the tile right of the empty cell into it. */
export type PuzzleDir = 'up' | 'down' | 'left' | 'right';

export interface PuzzleState {
  size: PuzzleSize;
  /** Row by row; 0 is the empty cell. */
  cells: number[];
  /** Tiles moved so far (a click that slides three tiles counts three). */
  moves: number;
  state: 'play' | 'won';
}

/** The solved board: 1..n*n-1 in reading order, the empty cell last. */
export function goal(size: number): number[] {
  return Array.from({ length: size * size }, (_, i) => (i + 1) % (size * size));
}

export function isSolved(cells: number[]): boolean {
  for (let i = 0; i < cells.length - 1; i++) if (cells[i] !== i + 1) return false;
  return cells[cells.length - 1] === 0;
}

/** Pairs of tiles (the empty cell left out) that stand in the wrong order. */
export function inversions(cells: number[]): number {
  const tiles = cells.filter((v) => v);
  let n = 0;
  for (let i = 0; i < tiles.length; i++) for (let j = i + 1; j < tiles.length; j++) if (tiles[i] > tiles[j]) n++;
  return n;
}

/**
 * True when slides can reach the goal. Odd widths: an even number of inversions. Even widths: the inversions plus
 * the empty cell's row counted from the bottom (1 = bottom row) must be odd.
 */
export function isSolvable(size: number, cells: number[]): boolean {
  const inv = inversions(cells);
  if (size % 2) return inv % 2 === 0;
  const fromBottom = size - Math.floor(cells.indexOf(0) / size);
  return (inv + fromBottom) % 2 === 1;
}

/** A random board that can be solved and is not solved yet. */
export function newPuzzle(size: PuzzleSize, rng: () => number = Math.random): PuzzleState {
  const cells = goal(size);
  for (let i = cells.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [cells[i], cells[j]] = [cells[j], cells[i]];
  }
  if (!isSolvable(size, cells)) {
    // Swapping two tiles (not the empty cell) flips the parity, which makes it solvable.
    const [a, b] = cells.flatMap((v, i) => (v ? [i] : [])).slice(0, 2);
    [cells[a], cells[b]] = [cells[b], cells[a]];
  }
  if (isSolved(cells)) return newPuzzle(size, rng);
  return { size, cells, moves: 0, state: 'play' };
}

/**
 * Slides every tile between cell `at` and the empty cell one step toward the empty cell, when they share a row or a
 * column (a click on a tile next to the gap moves just that tile). Anything else returns the same state.
 */
export function slideAt(s: PuzzleState, at: number): PuzzleState {
  if (s.state !== 'play' || at < 0 || at >= s.cells.length) return s;
  const n = s.size;
  const gap = s.cells.indexOf(0);
  if (at === gap) return s;
  let step: number;
  if (Math.floor(at / n) === Math.floor(gap / n)) step = at > gap ? 1 : -1;
  else if (at % n === gap % n) step = at > gap ? n : -n;
  else return s;
  const cells = s.cells.slice();
  let count = 0;
  for (let i = gap; i !== at; i += step) { cells[i] = cells[i + step]; count++; }
  cells[at] = 0;
  return { ...s, cells, moves: s.moves + count, state: isSolved(cells) ? 'won' : 'play' };
}

/** The cell whose tile moves into the gap for a direction, or -1 when there is none. */
export function sourceFor(size: number, cells: number[], dir: PuzzleDir): number {
  const gap = cells.indexOf(0);
  const x = gap % size, y = Math.floor(gap / size);
  if (dir === 'left') return x + 1 < size ? gap + 1 : -1;
  if (dir === 'right') return x > 0 ? gap - 1 : -1;
  if (dir === 'up') return y + 1 < size ? gap + size : -1;
  return y > 0 ? gap - size : -1;
}

/** One tile moves into the gap in a direction; the same state when no tile can. */
export function slideDir(s: PuzzleState, dir: PuzzleDir): PuzzleState {
  const at = sourceFor(s.size, s.cells, dir);
  return at < 0 ? s : slideAt(s, at);
}

export interface RankEntry {
  /** Clear time in milliseconds. */
  ms: number;
  moves: number;
  /** When it was set (epoch ms). */
  at: number;
}

export const RANK_SIZE = 5;

/**
 * Adds a clear to a ranking: sorted by time, then fewer moves, then the older entry first; at most `max` kept.
 * `place` is the 1-based place of the new entry, or 0 when it did not make the list.
 */
export function addRank(list: RankEntry[], entry: RankEntry, max = RANK_SIZE): { list: RankEntry[]; place: number } {
  const all = [...list, entry].sort((a, b) => a.ms - b.ms || a.moves - b.moves || a.at - b.at).slice(0, max);
  return { list: all, place: all.indexOf(entry) + 1 };
}

/** A ranking read back from storage, with anything malformed dropped. */
export function parseRank(raw: string | null): RankEntry[] {
  try {
    const v: unknown = JSON.parse(raw ?? '[]');
    if (!Array.isArray(v)) return [];
    return v.filter((e): e is RankEntry => !!e && typeof e === 'object'
      && Number.isFinite((e as RankEntry).ms) && (e as RankEntry).ms > 0
      && Number.isFinite((e as RankEntry).moves) && Number.isFinite((e as RankEntry).at)).slice(0, RANK_SIZE);
  } catch { return []; }
}

/** A clear time as m:ss.t (tenths), e.g. 1:05.3; minutes grow past 59. */
export function fmtTime(ms: number): string {
  const tenths = Math.floor(Math.max(0, ms) / 100);
  const m = Math.floor(tenths / 600), s = Math.floor(tenths / 10) % 60;
  return `${m}:${String(s).padStart(2, '0')}.${tenths % 10}`;
}
