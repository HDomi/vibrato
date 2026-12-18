import { useEffect, useRef, useState } from 'react';
import { t, useLang } from '../../lib/i18n';
import {
  addRank, fmtTime, newPuzzle, parseRank, PUZZLE_SIZES, slideAt, slideDir,
  type PuzzleDir, type PuzzleSize, type PuzzleState, type RankEntry,
} from '../../lib/term/games/puzzle';
import { Kbd } from './text';
import type { BodyProps } from './TermPanes';

const TITLE = [
  '####  #   # ##### ##### #     #####',
  '#   # #   #    #     #  #     #    ',
  '####  #   #   #     #   #     #### ',
  '#     #   #  #     #    #     #    ',
  '#      ###  ##### ##### ##### #####',
];

const STAGE_KEY = 'vibe.game.puzzle.stage';
const rankKey = (n: PuzzleSize) => `vibe.game.puzzle.rank.${n}`;
const readStage = (): PuzzleSize => { try { const v = Number(localStorage.getItem(STAGE_KEY)); return (PUZZLE_SIZES as readonly number[]).includes(v) ? v as PuzzleSize : 3; } catch { return 3; } };
const readRank = (n: PuzzleSize): RankEntry[] => { try { return parseRank(localStorage.getItem(rankKey(n))); } catch { return []; } };
const readRanks = () => Object.fromEntries(PUZZLE_SIZES.map((n) => [n, readRank(n)])) as Record<PuzzleSize, RankEntry[]>;
const stageOf = (n: PuzzleSize) => PUZZLE_SIZES.indexOf(n) + 1;
const day = (at: number) => { const d = new Date(at); return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`; };

const KEYS: Record<string, PuzzleDir> = {
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
  w: 'up', s: 'down', a: 'left', d: 'right', k: 'up', j: 'down', h: 'left', l: 'right',
};

/** Board line height in em: tiles are placed in em and ch so they sit exactly on the text grid. */
const LH = 1.25;

/**
 * `game puzzle` (terminal mode): the sliding number puzzle in three stages (3x3, 4x4, 5x5). The board is a `+--+`
 * text grid with the tiles laid on it; a tile slides to its new cell. Arrows (or WASD / hjkl) move the tile next to
 * the gap into it, a click on a tile in the gap's row or column slides that whole run. The clock starts on the
 * first move and stops while the window lacks the focus; each stage keeps its five fastest clears.
 */
export function PuzzleGame({ pane, env, focused, focusTick, cmd }: BodyProps) {
  useLang();
  const box = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLSpanElement>(null);
  const [stage, setStage] = useState<PuzzleSize>(readStage);
  const [ranks, setRanks] = useState(readRanks);
  const [phase, setPhase] = useState<'menu' | 'play'>('menu');
  const [game, setGame] = useState<PuzzleState | null>(null);
  /** The place the last clear took in its stage's ranking (0: did not make it). */
  const [place, setPlace] = useState(0);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [room, setRoom] = useState({ cols: 60, lines: 20 });
  const [, setFrame] = useState(0);
  /** Time banked so far, and since when it has been running (0 while stopped). */
  const clock = useRef({ ms: 0, since: 0 });
  const elapsed = () => clock.current.ms + (clock.current.since ? performance.now() - clock.current.since : 0);

  useEffect(() => { if (focused && !cmdOpen) box.current?.focus(); }, [focused, focusTick, cmdOpen]);
  useEffect(() => {
    const h = (e: Event) => { if ((e as CustomEvent<string>).detail === pane.id) setCmdOpen(true); };
    window.addEventListener('term:cmd', h);
    return () => window.removeEventListener('term:cmd', h);
  }, [pane.id]);
  // The window's size in characters and lines decides how big a cell is drawn.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => {
      const cw = (measure.current?.getBoundingClientRect().width ?? 80) / 10 || 8;
      const lh = (parseFloat(getComputedStyle(el).fontSize) || 13) * LH;
      // Less the padding and the key legend under the board.
      setRoom({ cols: Math.floor(el.clientWidth / cw) - 2, lines: Math.floor(el.clientHeight / lh) - 3 });
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // The clock runs from the first move to the clear, while the window has the focus; the header redraws at 10 Hz.
  const ticking = phase === 'play' && !!game && game.moves > 0 && game.state === 'play' && focused && !cmdOpen;
  useEffect(() => {
    if (!ticking) return;
    clock.current.since = performance.now();
    const timer = window.setInterval(() => setFrame((f) => f + 1), 100);
    return () => {
      window.clearInterval(timer);
      const c = clock.current;
      if (c.since) { c.ms += performance.now() - c.since; c.since = 0; }
    };
  }, [ticking]);

  const pick = (n: PuzzleSize) => { setStage(n); try { localStorage.setItem(STAGE_KEY, String(n)); } catch { /* ignore */ } };
  const start = (n: PuzzleSize = stage) => {
    pick(n);
    clock.current = { ms: 0, since: 0 };
    setGame(newPuzzle(n));
    setPlace(0);
    setPhase('play');
  };
  const leave = () => env.replace(pane.id, { kind: 'prompt', target: {} });

  const apply = (next: PuzzleState) => {
    const cur = game;
    if (!cur || next === cur) return;
    if (next.state === 'won') {
      // Stop the clock on the winning move itself, before the effect banks the rest.
      const ms = Math.max(100, Math.round(elapsed()));
      clock.current = { ms, since: 0 };
      const r = addRank(readRank(next.size), { ms, moves: next.moves, at: Date.now() });
      try { localStorage.setItem(rankKey(next.size), JSON.stringify(r.list)); } catch { /* ignore */ }
      setRanks(readRanks());
      setPlace(r.place);
    }
    setGame(next);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key;
    if (phase === 'menu' || !game) {
      const i = PUZZLE_SIZES.indexOf(stage);
      if (k === 'ArrowDown' || k === 'ArrowUp') pick(PUZZLE_SIZES[(i + (k === 'ArrowDown' ? 1 : PUZZLE_SIZES.length - 1)) % PUZZLE_SIZES.length]);
      else if (/^[1-3]$/.test(k)) pick(PUZZLE_SIZES[Number(k) - 1]);
      else if (k === 'Enter' || k === ' ') start();
      else if (k === 'Escape') leave();
      else return;
      e.preventDefault();
      return;
    }
    if (k === 'Escape') setPhase('menu');
    else if (k === 'n' || k === 'N') start(game.size);
    else if (game.state === 'won') {
      if (k === 'Enter' || k === ' ') start(game.size);
      else if (/^[1-3]$/.test(k)) start(PUZZLE_SIZES[Number(k) - 1]);
      else return;
    } else {
      const dir = KEYS[k] ?? KEYS[k.toLowerCase()];
      if (!dir) return;
      apply(slideDir(game, dir));
    }
    e.preventDefault();
  };

  const cur = phase === 'play' ? game : null;
  const n = cur?.size ?? stage;
  // Cells as wide as the window allows (8, 6 or 4 characters); tall cells (3 lines) when they fit.
  const w = room.cols >= n * 9 + 1 ? 8 : room.cols >= n * 7 + 1 ? 6 : 4;
  const h = room.lines >= n * 4 + 1 ? 3 : 1;
  const sep = '+' + `${'-'.repeat(w)}+`.repeat(n);
  const mid = '|' + `${' '.repeat(w)}|`.repeat(n);
  const best = ranks[n][0]?.ms;
  const shown = cur ? (cur.state === 'won' ? clock.current.ms : elapsed()) : 0;
  return (
    <>
      <div className="shrink-0 px-2 flex gap-2 whitespace-nowrap">
        <span><span className="term-dim">{t('term.game.mine.time')} </span><span className="term-accent">{fmtTime(shown)}</span></span>
        <span className="flex-1 text-center term-dim truncate">
          puzzle · {t('term.game.puzzle.stage', { n: stageOf(n) })} · {n}×{n}{cur ? ` · ${t('term.game.puzzle.moves', { n: cur.moves })}` : ''}
        </span>
        <span><span className="term-dim">{t('term.game.best')} </span><span className={place === 1 && cur?.state === 'won' ? 'term-ok' : 'term-accent'}>{best ? fmtTime(best) : '-:--.-'}</span></span>
      </div>
      <div ref={box} tabIndex={0} onKeyDown={onKeyDown}
        className="flex-1 min-h-0 overflow-hidden outline-none px-2 py-1 flex flex-col items-center justify-center">
        <span ref={measure} aria-hidden className="absolute invisible whitespace-pre">0000000000</span>
        {!cur ? (
          <div className="text-center">
            {TITLE.map((l, i) => <div key={i} className="term-warn whitespace-pre">{l}</div>)}
            <div className="mt-2">{t('term.game.puzzle.tagline')}</div>
            <div className="term-dim">{t('term.game.puzzle.rules')}</div>
            <div className="mt-2 text-left inline-block">
              <div className="term-dim">{t('term.game.puzzle.stages')}</div>
              {PUZZLE_SIZES.map((s, i) => (
                <div key={s} className={`flex gap-3 cursor-default px-1 ${s === stage ? 'term-sel' : ''}`}
                  onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); pick(s); box.current?.focus(); }} onDoubleClick={() => start(s)}>
                  <span className={s === stage ? 'term-accent' : 'term-dim'}>{s === stage ? '>' : ' '} {i + 1}</span>
                  <span className="w-16">{t('term.game.puzzle.stage', { n: i + 1 })}</span>
                  <span className="term-dim w-12">{s}×{s}</span>
                  <span className="term-dim">{t('term.game.best')} {ranks[s][0] ? fmtTime(ranks[s][0].ms) : '-:--.-'}</span>
                </div>
              ))}
              <div className="term-dim mt-2">{t('term.game.puzzle.rank', { n: stageOf(stage) })}</div>
              {ranks[stage].length ? ranks[stage].map((r, i) => (
                <div key={i} className="flex gap-3 px-1">
                  <span className={i === 0 ? 'term-warn' : 'term-dim'}>{i + 1}.</span>
                  <span className="term-accent w-16">{fmtTime(r.ms)}</span>
                  <span className="term-dim w-24">{t('term.game.puzzle.moves', { n: r.moves })}</span>
                  <span className="term-dim">{day(r.at)}</span>
                </div>
              )) : <div className="term-dim px-1">  {t('term.game.puzzle.noRank')}</div>}
            </div>
            <div className="mt-2"><Kbd>↑</Kbd><Kbd>↓</Kbd> {t('term.game.choose')}  <Kbd>↩</Kbd> {t('term.game.start')}  <Kbd>Esc</Kbd> {t('term.game.exit')}</div>
          </div>
        ) : (
          <>
            <div className="relative whitespace-pre select-none" style={{ lineHeight: LH }}>
              {Array.from({ length: n * (h + 1) + 1 }, (_, i) => <div key={i} className="term-dim">{i % (h + 1) ? mid : sep}</div>)}
              {cur.cells.map((v, at) => v ? { v, at } : null).filter((c): c is { v: number; at: number } => !!c)
                .sort((a, b) => a.v - b.v)
                .map(({ v, at }) => {
                  const x = at % n, y = Math.floor(at / n);
                  const home = v === at + 1;
                  const color = home ? 'var(--term-ok)' : 'var(--term-fg)';
                  return (
                    <div key={v} className="merge-tile absolute left-0 top-0 cursor-default" style={{
                      width: `${w}ch`, height: `${h * LH}em`, transform: `translate(${1 + x * (w + 1)}ch, ${(1 + y * (h + 1)) * LH}em)`,
                    }} onMouseDown={(e) => { if (e.button !== 0) return; e.preventDefault(); box.current?.focus(); apply(slideAt(cur, at)); }}>
                      <div className="w-full h-full flex items-center justify-center"
                        style={{ color, background: `color-mix(in srgb, ${color} ${home ? 16 : 10}%, var(--term-bg))`, fontWeight: home ? 700 : undefined }}>
                        {v}
                      </div>
                    </div>
                  );
                })}
              {cur.state === 'won' && (
                <div className="absolute inset-0 z-10 flex flex-col items-center justify-center text-center">
                  <div className="px-2 py-1 bg-[var(--term-bg)]">
                    <div className="term-ok">== CLEAR ==</div>
                    <div><span className="term-accent">{fmtTime(clock.current.ms)}</span> · {t('term.game.puzzle.moves', { n: cur.moves })}</div>
                    <div className={place === 1 ? 'term-ok' : place ? 'term-warn' : 'term-dim'}>
                      {place === 1 ? t('term.game.newBest') : place ? t('term.game.puzzle.place', { n: place }) : `${t('term.game.best')} ${best ? fmtTime(best) : '-:--.-'}`}
                    </div>
                    <div className="mt-1"><Kbd>↩</Kbd> {t('term.game.again')}  <Kbd>1</Kbd><Kbd>2</Kbd><Kbd>3</Kbd> {t('term.game.puzzle.stages')}  <Kbd>Esc</Kbd> {t('term.game.menu')}</div>
                  </div>
                </div>
              )}
            </div>
            <div className="mt-1 term-dim">
              {!focused && cur.state === 'play' && cur.moves > 0
                ? <>-- {t('term.game.paused')} --</>
                : <><Kbd>←</Kbd><Kbd>↑</Kbd><Kbd>↓</Kbd><Kbd>→</Kbd> {t('term.game.puzzle.slide')}  <Kbd>N</Kbd> {t('term.game.mine.new')}  <Kbd>Esc</Kbd> {t('term.game.menu')}</>}
            </div>
          </>
        )}
      </div>
      {cmdOpen && cmd({ mode: 'cmd', onSubmit: () => setCmdOpen(false), onEscape: () => setCmdOpen(false) })}
    </>
  );
}
