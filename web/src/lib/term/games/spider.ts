/**
 * "spider": the two-deck patience (`game spider`, terminal mode). Pure rules, no DOM or timers.
 *
 * 104 cards in 10 columns (6, 6, 6, 6, 5, 5, 5, 5, 5, 5; only the last card of each face up) and a stock of 50.
 * A face-up run of one suit counting down by one moves as a whole onto a card one rank higher (any suit) or into an
 * empty column. A turned-over card under a move flips up. Dealing puts one card on every column and needs no column
 * empty. A whole King-to-Ace run of one suit leaves the table; eight of them win. The level is the number of suits.
 * Score: 500 to start, -1 a move or deal, +100 a finished run.
 */

export const SPIDER_LEVELS = ['easy', 'normal', 'hard'] as const;
export type SpiderLevel = (typeof SPIDER_LEVELS)[number];
export const SPIDER_SUITS: Record<SpiderLevel, number> = { easy: 1, normal: 2, hard: 4 };

/** Suit 0 ♠, 1 ♥, 2 ♣, 3 ♦ (two suits: ♠ ♥). */
export const SUIT_CHARS = ['♠', '♥', '♣', '♦'] as const;
export const isRed = (suit: number) => suit === 1 || suit === 3;
export const RANK_CHARS = ['', 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'] as const;

export const COLUMNS = 10;
export const SETS = 8;
export const START_SCORE = 500;

export interface Card { suit: number; rank: number; up: boolean }

export interface SpiderState {
  level: SpiderLevel;
  cols: Card[][];
  stock: Card[];
  /** Suits of the finished runs, in the order they left. */
  done: number[];
  score: number;
  moves: number;
  won: boolean;
}

export interface SpiderMove { from: number; row: number; to: number }

export function shuffledDeck(level: SpiderLevel, rng: () => number = Math.random): Card[] {
  const suits = SPIDER_SUITS[level];
  const deck: Card[] = [];
  for (let set = 0; set < SETS; set++) for (let rank = 1; rank <= 13; rank++) deck.push({ suit: set % suits, rank, up: false });
  for (let i = deck.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [deck[i], deck[j]] = [deck[j], deck[i]]; }
  return deck;
}

export function newSpider(level: SpiderLevel, rng?: () => number): SpiderState {
  const deck = shuffledDeck(level, rng);
  const cols: Card[][] = Array.from({ length: COLUMNS }, () => []);
  let k = 0;
  for (let c = 0; c < COLUMNS; c++) {
    const n = c < 4 ? 6 : 5;
    for (let i = 0; i < n; i++) cols[c].push({ ...deck[k++], up: i === n - 1 });
  }
  return { level, cols, stock: deck.slice(k), done: [], score: START_SCORE, moves: 0, won: false };
}

/** Whether cards `row`..end of column `col` are a face-up run of one suit counting down by one. */
export function isRun(s: SpiderState, col: number, row: number): boolean {
  const c = s.cols[col];
  if (!c || row < 0 || row >= c.length) return false;
  for (let i = row; i < c.length; i++) {
    if (!c[i].up) return false;
    if (i > row && (c[i].suit !== c[i - 1].suit || c[i].rank !== c[i - 1].rank - 1)) return false;
  }
  return true;
}

/** The highest row a run can be picked up from in column `col` (its length if empty). */
export function runStart(s: SpiderState, col: number): number {
  const c = s.cols[col];
  let row = c.length;
  while (row > 0 && isRun(s, col, row - 1)) row--;
  return row;
}

/** Whether a run headed by `card` may go onto column `to`. */
export function fits(s: SpiderState, card: Card, to: number): boolean {
  const c = s.cols[to];
  if (!c) return false;
  if (!c.length) return true;
  const top = c[c.length - 1];
  return top.up && top.rank === card.rank + 1;
}

export function canMove(s: SpiderState, m: SpiderMove): boolean {
  return !s.won && m.from !== m.to && isRun(s, m.from, m.row) && fits(s, s.cols[m.from][m.row], m.to);
}

/** Flips each column's last card up and takes away finished King-to-Ace runs (scoring them). */
function settle(s: SpiderState): SpiderState {
  const cols = s.cols.map((c) => c.slice());
  const done = s.done.slice();
  let score = s.score;
  for (const c of cols) {
    if (c.length >= 13) {
      const head = c.length - 13;
      const k = c[head];
      if (k.rank === 13 && c.slice(head).every((x, i) => x.up && x.suit === k.suit && x.rank === 13 - i)) {
        c.splice(head);
        done.push(k.suit);
        score += 100;
      }
    }
    if (c.length && !c[c.length - 1].up) c[c.length - 1] = { ...c[c.length - 1], up: true };
  }
  return { ...s, cols, done, score, won: done.length >= SETS };
}

/** Moves the run at `row` of `from` onto `to`; null when it may not go. */
export function move(s: SpiderState, m: SpiderMove): SpiderState | null {
  if (!canMove(s, m)) return null;
  const cols = s.cols.map((c) => c.slice());
  cols[m.to].push(...cols[m.from].splice(m.row));
  return settle({ ...s, cols, score: s.score - 1, moves: s.moves + 1 });
}

export function canDeal(s: SpiderState): boolean {
  return !s.won && s.stock.length > 0 && s.cols.every((c) => c.length > 0);
}

/** One face-up card from the stock onto every column; null when the stock is empty or a column is. */
export function deal(s: SpiderState): SpiderState | null {
  if (!canDeal(s)) return null;
  const stock = s.stock.slice();
  const cols = s.cols.map((c) => [...c, { ...stock.shift()!, up: true }]);
  return settle({ ...s, cols, stock, score: s.score - 1, moves: s.moves + 1 });
}

/** Deals left in the stock. */
export const dealsLeft = (s: SpiderState) => Math.floor(s.stock.length / COLUMNS);

/**
 * Every useful move, scored by how much it helps (best first). Only whole runs move here: splitting a one-suit run
 * or shuffling a run between two equally good places never helps, so those are left out.
 */
export function moves(s: SpiderState): (SpiderMove & { value: number })[] {
  const out: (SpiderMove & { value: number })[] = [];
  for (let from = 0; from < COLUMNS; from++) {
    const col = s.cols[from];
    const row = runStart(s, from);
    if (row >= col.length) continue;
    const card = col[row];
    const under = row > 0 ? col[row - 1] : null;
    /** Already on a card one higher (another suit, or it would be part of the run). */
    const seated = !!under && under.up && under.rank === card.rank + 1;
    for (let to = 0; to < COLUMNS; to++) {
      if (to === from || !fits(s, card, to)) continue;
      const dest = s.cols[to];
      if (!dest.length) {
        // An empty column is worth spending only to turn a card over.
        if (under && !under.up) out.push({ from, row, to, value: 1 });
        continue;
      }
      const sameSuit = dest[dest.length - 1].suit === card.suit;
      if (seated && !sameSuit) continue;
      let value = sameSuit ? 6 : 2;
      if (!under) value += 4;
      else if (!under.up) value += 5;
      out.push({ from, row, to, value });
    }
  }
  return out.sort((a, b) => b.value - a.value);
}

/** The best move to suggest, or null when there is none (deal or undo then). */
export function hint(s: SpiderState): SpiderMove | null {
  const m = moves(s)[0];
  return m ? { from: m.from, row: m.row, to: m.to } : null;
}

/** Where the run at `row` of `from` goes best (same suit first, then any card, then an empty column), or null. */
export function autoTarget(s: SpiderState, from: number, row: number): number | null {
  if (!isRun(s, from, row)) return null;
  const card = s.cols[from][row];
  let best: number | null = null;
  let bestValue = -1;
  for (let i = 1; i < COLUMNS; i++) {
    const to = (from + i) % COLUMNS;
    if (!fits(s, card, to)) continue;
    const dest = s.cols[to];
    const value = !dest.length ? (row === 0 ? -1 : 0) : dest[dest.length - 1].suit === card.suit ? 2 : 1;
    if (value > bestValue) { best = to; bestValue = value; }
  }
  return bestValue < 0 ? null : best;
}

export function cardText(c: Card): string {
  return `${RANK_CHARS[c.rank]}${SUIT_CHARS[c.suit]}`;
}
