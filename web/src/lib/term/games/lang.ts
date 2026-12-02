/**
 * "lang": a typing game for the terminal mode (`game lang`). Pure rules, no DOM or timers, so the tests can run it.
 *
 * Words in Korean or English drop in from above the field, one row per second. Typing a word exactly (the lowest
 * one, if it is on screen twice) pops it for points; a word that reaches the input line is a miss, and
 * MAX_MISSES misses end the game. New words come more often as the score grows; the fall speed stays the same.
 */

export const GAME_NAMES = ['lang'] as const;
export type GameName = (typeof GAME_NAMES)[number];

export const MAX_MISSES = 5;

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

/** Seconds between new words: 3 at the start, down to 1 as the score grows. */
export function spawnEvery(score: number): number {
  return Math.max(1, 3 - Math.floor(score / 250) * 0.25);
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
  /** Seconds until the next word. */
  spawnIn: number;
}

export function newGame(): LangState {
  return { words: [], pops: [], score: 0, misses: 0, missed: [], over: false, nextId: 1, spawnIn: 0 };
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
 * One second of play in a field `rows` tall and `cols` wide: every word drops a row (from y = -1, above the field);
 * those that reach `rows` (the input line) are misses; a new word comes in when it is due. `now` stamps misses.
 */
export function step(s: LangState, rows: number, cols: number, now: number, rng: () => number = Math.random): LangState {
  if (s.over) return s;
  const moved = s.words.map((w) => ({ ...w, y: w.y + 1 }));
  const landed = moved.filter((w) => w.y >= rows);
  let words = moved.filter((w) => w.y < rows);
  const misses = s.misses + landed.length;
  let { nextId } = s;
  let spawnIn = s.spawnIn - 1;
  if (spawnIn <= 0) {
    const text = pickWord(words.map((w) => w.text), rng);
    const x = Math.floor(rng() * Math.max(1, cols - cellWidth(text) + 1));
    words = [...words, { id: nextId++, text, x, y: -1 }];
    spawnIn = spawnEvery(s.score);
  }
  return {
    ...s, words, misses, nextId, spawnIn,
    missed: [...s.missed.filter((m) => now - m.at < 1500), ...landed.map((w) => ({ id: w.id, text: w.text, x: w.x, at: now }))],
    over: misses >= MAX_MISSES,
  };
}

/** Typed `input`: pops the lowest word it matches (English ignores case). */
export function typeWord(s: LangState, input: string, now: number): { state: LangState; hit: boolean } {
  const want = input.trim().toLowerCase();
  if (!want || s.over) return { state: s, hit: false };
  const match = s.words.filter((w) => w.y >= 0 && w.text.toLowerCase() === want).sort((a, b) => b.y - a.y)[0];
  if (!match) return { state: s, hit: false };
  const gained = points(match.text);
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
