/**
 * "lang": a typing game for the terminal mode (`game lang`). Pure rules, no DOM or timers, so the tests can run it.
 *
 * Words in Korean or English drop in from above the field. Typing a word exactly and pressing Enter (the lowest
 * one, if it is on screen twice) pops it for points; a word that reaches the input line is a miss, and
 * MAX_MISSES misses end the game. The difficulty sets how fast words fall and how often new ones come; "auto"
 * starts easy and goes up a level every LEVEL_POINTS points.
 */

export const MAX_MISSES = 5;

export const DIFFICULTIES = ['auto', 'easy', 'normal', 'hard'] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];

/** Points per level in "auto". */
export const LEVEL_POINTS = 150;

/** A row's fall time and the time between new words, in ms. Easy is the first version's pace: a row a second. */
const PACE: Record<Exclude<Difficulty, 'auto'>, { fallMs: number; spawnMs: number }> = {
  easy: { fallMs: 1000, spawnMs: 3000 },
  normal: { fallMs: 700, spawnMs: 2000 },
  hard: { fallMs: 450, spawnMs: 1200 },
};

/** "auto": level 1 at the start, one more every LEVEL_POINTS points. */
export function level(score: number): number {
  return 1 + Math.floor(score / LEVEL_POINTS);
}

export function pace(difficulty: Difficulty, score: number): { fallMs: number; spawnMs: number } {
  if (difficulty !== 'auto') return PACE[difficulty];
  const l = level(score) - 1;
  return { fallMs: Math.max(350, 1000 - l * 70), spawnMs: Math.max(900, 3000 - l * 250) };
}

/** Score multiplier: harder pays more ("auto" by its level). */
export function multiplier(difficulty: Difficulty, score: number): number {
  if (difficulty === 'auto') return 1 + (level(score) - 1) * 0.25;
  return difficulty === 'hard' ? 2 : difficulty === 'normal' ? 1.5 : 1;
}

const KO = [
  '사과', '바다', '하늘', '구름', '나무', '고양이', '강아지', '자전거', '컴퓨터', '키보드', '모니터', '터미널', '바람', '노을', '달빛',
  '별자리', '호수', '산책', '여름', '겨울', '봄비', '가을', '눈사람', '커피', '라면', '김밥', '떡볶이', '비빔밥', '도서관', '연필',
  '지우개', '공책', '시계', '안경', '우산', '가방', '신발', '모자', '창문', '거울', '전구', '냉장고', '세탁기', '지하철', '버스',
  '기차', '비행기', '우주', '행성', '은하수', '로켓', '파도', '모래', '조개', '등대', '섬', '숲', '폭포', '계곡', '단풍', '벚꽃',
  '해바라기', '장미', '튤립', '선인장', '거북이', '토끼', '다람쥐', '부엉이', '펭귄', '고래', '돌고래', '문어', '사자', '호랑이',
  '코끼리', '기린', '얼룩말', '음악', '노래', '기타', '피아노', '드럼', '영화', '사진', '그림', '물감', '편지', '우체국', '친구',
  '가족', '선물', '축제', '불꽃', '번개', '무지개', '안개', '서리', '햇살', '그림자', '약속', '용기', '희망', '추억', '시간',
  '변수', '함수', '배열', '객체', '서버', '브라우저', '데이터', '알고리즘', '저장소', '커밋', '브랜치', '빌드', '배포', '테스트',
];

const EN = [
  'apple', 'river', 'cloud', 'tiger', 'piano', 'rocket', 'planet', 'garden', 'window', 'pencil', 'coffee', 'bridge', 'forest', 'island',
  'orange', 'silver', 'thunder', 'shadow', 'candle', 'harbor', 'lemon', 'mirror', 'paper', 'pocket', 'quiet', 'random', 'signal',
  'spring', 'summer', 'winter', 'autumn', 'storm', 'ocean', 'desert', 'valley', 'canyon', 'meadow', 'comet', 'galaxy', 'orbit',
  'pixel', 'vector', 'buffer', 'cursor', 'kernel', 'socket', 'thread', 'binary', 'syntax', 'string', 'number', 'object', 'branch',
  'commit', 'merge', 'deploy', 'server', 'client', 'router', 'module', 'import', 'export', 'async', 'await', 'promise', 'shell',
  'terminal', 'keyboard', 'monitor', 'laptop', 'battery', 'charger', 'castle', 'dragon', 'wizard', 'knight', 'puzzle', 'riddle',
  'jungle', 'monkey', 'rabbit', 'turtle', 'penguin', 'dolphin', 'falcon', 'eagle', 'spider', 'violet', 'crimson', 'amber',
  'velvet', 'marble', 'copper', 'cobalt', 'basket', 'ticket', 'rocket', 'travel', 'voyage', 'anchor', 'lantern', 'compass',
  'blanket', 'cookie', 'muffin', 'noodle', 'pepper', 'tomato', 'banana', 'cherry', 'melon', 'grape', 'mango', 'peach',
];

/** The word lists (Korean and English), for tests. */
export const WORDS = { ko: KO, en: EN } as const;

/** Columns a word takes on screen: Hangul and other wide characters count two. */
export function cellWidth(text: string): number {
  let w = 0;
  for (const ch of text) w += /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/.test(ch) ? 2 : 1;
  return w;
}

/** Points for a word: longer words are worth more. */
export function points(text: string): number {
  return 10 + cellWidth(text) * 5;
}

export interface FallingWord { id: number; text: string; x: number; y: number }
/** A word just typed: shown bursting for a moment where it was. */
export interface Pop { id: number; text: string; x: number; y: number; points: number; at: number }

export interface LangState {
  words: FallingWord[];
  pops: Pop[];
  score: number;
  misses: number;
  /** Words that reached the input line, shown at the bottom for a moment (id, x, at). */
  missed: { id: number; text: string; x: number; at: number }[];
  over: boolean;
  nextId: number;
  /** ms until the next word. */
  spawnIn: number;
  difficulty: Difficulty;
}

export function newGame(difficulty: Difficulty = 'easy'): LangState {
  return { words: [], pops: [], score: 0, misses: 0, missed: [], over: false, nextId: 1, spawnIn: 0, difficulty };
}

/** A random word, Korean or English, not already falling. */
export function pickWord(onScreen: readonly string[], rng: () => number = Math.random): string {
  for (let tries = 0; tries < 20; tries++) {
    const list = rng() < 0.5 ? KO : EN;
    const w = list[Math.floor(rng() * list.length)];
    if (!onScreen.includes(w)) return w;
  }
  return EN[Math.floor(rng() * EN.length)];
}

/**
 * One fall step (pace().fallMs of play) in a field `rows` tall and `cols` wide: every word drops a row (from y = -1,
 * above the field); those that reach `rows` (the input line) are misses; a new word comes in when it is due.
 * `now` stamps misses.
 */
export function step(s: LangState, rows: number, cols: number, now: number, rng: () => number = Math.random): LangState {
  if (s.over) return s;
  const moved = s.words.map((w) => ({ ...w, y: w.y + 1 }));
  const landed = moved.filter((w) => w.y >= rows);
  let words = moved.filter((w) => w.y < rows);
  const misses = s.misses + landed.length;
  let { nextId } = s;
  const p = pace(s.difficulty, s.score);
  let spawnIn = s.spawnIn - p.fallMs;
  if (spawnIn <= 0) {
    const text = pickWord(words.map((w) => w.text), rng);
    const x = Math.floor(rng() * Math.max(1, cols - cellWidth(text) + 1));
    words = [...words, { id: nextId++, text, x, y: -1 }];
    spawnIn = p.spawnMs;
  }
  return {
    ...s, words, misses, nextId, spawnIn,
    missed: [...s.missed.filter((m) => now - m.at < 1500), ...landed.map((w) => ({ id: w.id, text: w.text, x: w.x, at: now }))],
    over: misses >= MAX_MISSES,
  };
}

/**
 * The speed bonus: a word shot at the top row is worth x2, one about to land x0.5, in a straight line between.
 * `rows` 0 (unknown field): no bonus.
 */
export function speedFactor(y: number, rows: number): number {
  if (rows <= 1) return 1;
  return 2 - 1.5 * Math.min(1, Math.max(0, y / (rows - 1)));
}

/** Typed `input` (Enter): pops the lowest word it matches (English ignores case); higher on screen pays more. */
export function typeWord(s: LangState, input: string, now: number, rows = 0): { state: LangState; hit: boolean } {
  const want = input.trim().toLowerCase();
  if (!want || s.over) return { state: s, hit: false };
  const match = s.words.filter((w) => w.y >= 0 && w.text.toLowerCase() === want).sort((a, b) => b.y - a.y)[0];
  if (!match) return { state: s, hit: false };
  const gained = Math.round(points(match.text) * multiplier(s.difficulty, s.score) * speedFactor(match.y, rows));
  return {
    hit: true,
    state: {
      ...s,
      words: s.words.filter((w) => w.id !== match.id),
      pops: [...s.pops.filter((p) => now - p.at < 1000), { id: match.id, text: match.text, x: match.x, y: match.y, points: gained, at: now }],
      score: s.score + gained,
    },
  };
}
