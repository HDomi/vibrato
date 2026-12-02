/**
 * "mine": find the mines on a grid (`game mine`, terminal mode). Pure rules, no DOM or timers.
 *
 * Opening a cell shows how many of its 8 neighbours hide a mine; a 0 opens its neighbours too. The first cell opened
 * is never a mine (nor its neighbours): mines are laid only then. Flags mark suspected mines; opening a number whose
 * flags around it already match it opens the rest of its neighbours. Opening a mine loses; opening every safe cell wins.
 */

export const MINE_LEVELS = ['easy', 'normal', 'hard'] as const;
export type MineLevel = (typeof MINE_LEVELS)[number];

export const MINE_SIZES: Record<MineLevel, { w: number; h: number; mines: number }> = {
  easy: { w: 9, h: 9, mines: 10 },
  normal: { w: 16, h: 16, mines: 40 },
  hard: { w: 30, h: 16, mines: 99 },
};

export interface MineCell { mine: boolean; open: boolean; flag: boolean; n: number }

export interface MineState {
  level: MineLevel;
  w: number;
  h: number;
  mines: number;
  cells: MineCell[];
  /** Mines are laid on the first open. */
  laid: boolean;
  state: 'play' | 'won' | 'lost';
  /** The mine that went off. */
  boom: number | null;
}

export function newMines(level: MineLevel): MineState {
  const { w, h, mines } = MINE_SIZES[level];
  return { level, w, h, mines, cells: Array.from({ length: w * h }, () => ({ mine: false, open: false, flag: false, n: 0 })), laid: false, state: 'play', boom: null };
}

export function neighbours(s: Pick<MineState, 'w' | 'h'>, i: number): number[] {
  const x = i % s.w, y = Math.floor(i / s.w);
  const out: number[] = [];
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    if (!dx && !dy) continue;
    const nx = x + dx, ny = y + dy;
    if (nx >= 0 && ny >= 0 && nx < s.w && ny < s.h) out.push(ny * s.w + nx);
  }
  return out;
}

/** Lays the mines away from `safe` and its neighbours, and counts every cell's neighbouring mines. */
export function layMines(s: MineState, safe: number, rng: () => number = Math.random): MineState {
  const keep = new Set([safe, ...neighbours(s, safe)]);
  const spots = s.cells.map((_, i) => i).filter((i) => !keep.has(i));
  // On a board too small to keep a whole neighbourhood clear, only the cell itself stays safe.
  const pool = spots.length >= s.mines ? spots : s.cells.map((_, i) => i).filter((i) => i !== safe);
  for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
  const mined = new Set(pool.slice(0, s.mines));
  const cells = s.cells.map((c, i) => ({ ...c, mine: mined.has(i) }));
  for (let i = 0; i < cells.length; i++) cells[i].n = neighbours(s, i).filter((k) => cells[k].mine).length;
  return { ...s, cells, laid: true };
}

const won = (cells: MineCell[]) => cells.every((c) => c.mine || c.open);

/** Opens cell `i` (a 0 spreads to its neighbours). Flagged cells stay shut. */
export function open(s: MineState, i: number, rng?: () => number): MineState {
  if (s.state !== 'play' || i < 0 || i >= s.cells.length) return s;
  const base = s.laid ? s : layMines(s, i, rng);
  const c = base.cells[i];
  if (c.flag || c.open) return base;
  const cells = base.cells.map((x) => ({ ...x }));
  if (c.mine) {
    for (const x of cells) if (x.mine) x.open = true;
    return { ...base, cells, state: 'lost', boom: i };
  }
  const queue = [i];
  while (queue.length) {
    const k = queue.pop()!;
    const cell = cells[k];
    if (cell.open || cell.flag) continue;
    cell.open = true;
    if (cell.n === 0) for (const nb of neighbours(base, k)) if (!cells[nb].open && !cells[nb].mine) queue.push(nb);
  }
  return { ...base, cells, state: won(cells) ? 'won' : 'play' };
}

/** Marks or unmarks a shut cell as a mine. */
export function toggleFlag(s: MineState, i: number): MineState {
  if (s.state !== 'play' || s.cells[i]?.open) return s;
  return { ...s, cells: s.cells.map((c, k) => (k === i ? { ...c, flag: !c.flag } : c)) };
}

/** On an open number whose neighbouring flags match it: opens every other neighbour (may hit a misplaced flag's mine). */
export function chord(s: MineState, i: number): MineState {
  const c = s.cells[i];
  if (s.state !== 'play' || !c?.open || !c.n) return s;
  const around = neighbours(s, i);
  if (around.filter((k) => s.cells[k].flag).length !== c.n) return s;
  let next = s;
  for (const k of around) next = open(next, k);
  return next;
}

/** Opens a shut cell, or on an open number, its neighbours (one key does both). */
export function reveal(s: MineState, i: number, rng?: () => number): MineState {
  return s.cells[i]?.open ? chord(s, i) : open(s, i, rng);
}

export function flagsLeft(s: MineState): number {
  return s.mines - s.cells.filter((c) => c.flag).length;
}
