/**
 * "merge": slide number tiles and join equal ones (`game merge`, terminal mode). Pure rules, no DOM or timers.
 *
 * A move slides every tile as far as it goes in one direction; two equal tiles that meet join into one of twice the
 * value (a tile joins once per move) and the new value is added to the score. Every move that changes the board adds
 * a 2 (or, one time in ten, a 4) on a random empty cell. Reaching the board's goal tile wins, and play may go on after
 * that; a full board with no equal neighbours ends the game. Boards are 4x4, 5x5 or 6x6; bigger boards aim higher.
 *
 * Every tile keeps an id across moves so a window can animate it: after a move `tiles` holds each tile at its new
 * cell, the two tiles of a join marked `gone` (they slide onto the cell, then vanish) and the joined and new tiles
 * marked `born`.
 */

export const MERGE_SIZES = [4, 5, 6] as const;
export type MergeSize = (typeof MERGE_SIZES)[number];

export type MergeDir = 'up' | 'down' | 'left' | 'right';

/** The tile that wins on each board. */
export const MERGE_GOAL: Record<MergeSize, number> = { 4: 2048, 5: 4096, 6: 8192 };

export interface MergeTile {
  id: number;
  v: number;
  /** Cell index, row by row. */
  at: number;
  /** Joined into another tile on the last move: drawn sliding onto `at`, then hidden. */
  gone?: true;
  /** Made on the last move: by a join or as the new tile. */
  born?: 'merge' | 'spawn';
}

export interface MergeState {
  size: MergeSize;
  /** Row by row; 0 is empty. Always matches the tiles that are not `gone`. */
  cells: number[];
  tiles: MergeTile[];
  nextId: number;
  score: number;
  moves: number;
  /** 'won' stops play once at the goal tile; `keepGoing` returns to 'play' for good. */
  state: 'play' | 'won' | 'over';
  /** True once the goal was reached. */
  reached: boolean;
}

/** A board with two starting tiles. */
export function newMerge(size: MergeSize, rng: () => number = Math.random): MergeState {
  let s: MergeState = { size, cells: new Array(size * size).fill(0), tiles: [], nextId: 1, score: 0, moves: 0, state: 'play', reached: false };
  s = addTile(s, rng);
  return addTile(s, rng);
}

/** A 2 (or one time in ten a 4) on a random empty cell; the same state when the board is full. */
export function addTile(s: MergeState, rng: () => number = Math.random): MergeState {
  const empty: number[] = [];
  s.cells.forEach((v, i) => { if (!v) empty.push(i); });
  if (!empty.length) return s;
  const at = empty[Math.floor(rng() * empty.length)];
  const v = rng() < 0.1 ? 4 : 2;
  const cells = s.cells.slice();
  cells[at] = v;
  return { ...s, cells, tiles: [...s.tiles, { id: s.nextId, v, at, born: 'spawn' }], nextId: s.nextId + 1 };
}

/**
 * Slides one line toward its start (index 0): tiles close up and each pair of equal neighbours joins once, the pair
 * nearest the start first. Returns the new line, the points gained and which positions hold a joined tile.
 */
export function slideLine(line: number[]): { line: number[]; gained: number; joined: number[] } {
  const tiles = line.filter((v) => v);
  const out: number[] = [];
  const joined: number[] = [];
  let gained = 0;
  for (let i = 0; i < tiles.length; i++) {
    if (i + 1 < tiles.length && tiles[i] === tiles[i + 1]) {
      const v = tiles[i] * 2;
      joined.push(out.length);
      out.push(v);
      gained += v;
      i++;
    } else out.push(tiles[i]);
  }
  while (out.length < line.length) out.push(0);
  return { line: out, gained, joined };
}

/** The cell indices of each line for a direction, each listed from the side the tiles slide toward. */
export function lines(size: number, dir: MergeDir): number[][] {
  const out: number[][] = [];
  for (let a = 0; a < size; a++) {
    const line: number[] = [];
    for (let b = 0; b < size; b++) {
      if (dir === 'left') line.push(a * size + b);
      else if (dir === 'right') line.push(a * size + (size - 1 - b));
      else if (dir === 'up') line.push(b * size + a);
      else line.push((size - 1 - b) * size + a);
    }
    out.push(line);
  }
  return out;
}

/** True when no move can change the board: no empty cell and no equal neighbours. */
export function isStuck(size: number, cells: number[]): boolean {
  for (let i = 0; i < cells.length; i++) {
    if (!cells[i]) return false;
    if (i % size + 1 < size && cells[i] === cells[i + 1]) return false;
    if (i + size < cells.length && cells[i] === cells[i + size]) return false;
  }
  return true;
}

/** The board with last move's marks cleared: joined-away tiles dropped, nothing `born`. */
export function settle(s: MergeState): MergeState {
  return { ...s, tiles: s.tiles.filter((t) => !t.gone).map(({ id, v, at }) => ({ id, v, at })) };
}

/** One move. A move that changes nothing (or a game that is not in play) returns the same state. */
export function slide(s: MergeState, dir: MergeDir, rng: () => number = Math.random): MergeState {
  if (s.state !== 'play') return s;
  const byAt = new Map<number, MergeTile>();
  for (const t of s.tiles) if (!t.gone) byAt.set(t.at, t);
  const cells = new Array<number>(s.cells.length).fill(0);
  const tiles: MergeTile[] = [];
  let nextId = s.nextId;
  let gained = 0;
  let moved = false;
  for (const idx of lines(s.size, dir)) {
    const row = idx.map((i) => byAt.get(i)).filter((t): t is MergeTile => !!t);
    let k = 0;
    for (let j = 0; j < row.length; j++, k++) {
      const a = row[j], b = row[j + 1];
      const to = idx[k];
      if (b && a.v === b.v) {
        const v = a.v * 2;
        tiles.push({ id: a.id, v: a.v, at: to, gone: true }, { id: b.id, v: b.v, at: to, gone: true }, { id: nextId++, v, at: to, born: 'merge' });
        cells[to] = v;
        gained += v;
        moved = true;
        j++;
      } else {
        tiles.push({ id: a.id, v: a.v, at: to });
        cells[to] = a.v;
        if (to !== a.at) moved = true;
      }
    }
  }
  if (!moved) return s;
  const next = addTile({ ...s, cells, tiles, nextId, score: s.score + gained, moves: s.moves + 1 }, rng);
  const reachedNow = !s.reached && topTile(next) >= MERGE_GOAL[s.size];
  return { ...next, reached: s.reached || reachedNow, state: reachedNow ? 'won' : isStuck(s.size, next.cells) ? 'over' : 'play' };
}

/** Goes on playing after the goal tile (or ends it when the board is already stuck). */
export function keepGoing(s: MergeState): MergeState {
  if (s.state !== 'won') return s;
  return { ...s, state: isStuck(s.size, s.cells) ? 'over' : 'play' };
}

/** The biggest tile on the board. */
export function topTile(s: Pick<MergeState, 'cells'>): number {
  return Math.max(0, ...s.cells);
}
