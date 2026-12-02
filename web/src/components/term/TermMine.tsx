import { useEffect, useRef, useState } from 'react';
import { t, useLang } from '../../lib/i18n';
import { flagsLeft, MINE_LEVELS, MINE_SIZES, newMines, reveal, toggleFlag, type MineLevel, type MineState } from '../../lib/term/games/mine';
import { Kbd } from './text';
import type { BodyProps } from './TermPanes';

const TITLE = [
  '#   # ##### #   # #####',
  '## ##   #   ##  # #    ',
  '# # #   #   # # # #### ',
  '#   #   #   #  ## #    ',
  '#   # ##### #   # #####',
];

const LEVEL_KEY = 'vibe.game.mine.level';
const bestKey = (l: MineLevel) => `vibe.game.mine.best.${l}`;
const readLevel = (): MineLevel => { try { const v = localStorage.getItem(LEVEL_KEY); return (MINE_LEVELS as readonly string[]).includes(v ?? '') ? v as MineLevel : 'easy'; } catch { return 'easy'; } };
const readBest = (l: MineLevel): number | null => { try { const v = Number(localStorage.getItem(bestKey(l))); return v > 0 ? v : null; } catch { return null; } };
const readBests = () => Object.fromEntries(MINE_LEVELS.map((l) => [l, readBest(l)])) as Record<MineLevel, number | null>;

/** Colour of a count, like a terminal's 16 colours: 1 blue, 2 green, 3 red, 4 yellow, more red. */
const NUM_CLS = ['', 'term-accent', 'term-ok', 'term-err', 'term-warn', 'term-err', 'term-err', 'term-err', 'term-err'];

/**
 * `game mine` (terminal mode): find the mines. Text only: `#` shut, `F` flag, `.` empty, 1-8 counts, `*` mines.
 * Arrows move, Space / Enter open (on a number: open around it when its flags match), F flags; a click opens and a
 * right click flags. The clock runs from the first open and stops while the window lacks the focus.
 */
export function MineGame({ pane, env, focused, focusTick, cmd }: BodyProps) {
  useLang();
  const box = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLSpanElement>(null);
  const [level, setLevel] = useState<MineLevel>(readLevel);
  const [bests, setBests] = useState(readBests);
  const [phase, setPhase] = useState<'menu' | 'play'>('menu');
  const [game, setGame] = useState<MineState>(() => newMines(readLevel()));
  const [cur, setCur] = useState(0);
  const [ms, setMs] = useState(0);
  const [newBest, setNewBest] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [fit, setFit] = useState(3);

  useEffect(() => { if (focused && !cmdOpen) box.current?.focus(); }, [focused, focusTick, cmdOpen]);
  useEffect(() => {
    const h = (e: Event) => { if ((e as CustomEvent<string>).detail === pane.id) setCmdOpen(true); };
    window.addEventListener('term:cmd', h);
    return () => window.removeEventListener('term:cmd', h);
  }, [pane.id]);
  // Three characters a cell ("[#]" for the cursor) when the board fits the window, else two.
  useEffect(() => {
    const el = box.current, m = measure.current;
    if (!el || !m) return;
    const update = () => { const cw = m.getBoundingClientRect().width / 10 || 8; setFit(Math.floor(el.clientWidth / cw) >= game.w * 3 + 4 ? 3 : 2); };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [game.w]);
  // The clock: from the first open until the end, while the window has the focus.
  const ticking = phase === 'play' && game.laid && game.state === 'play' && focused && !cmdOpen;
  useEffect(() => {
    if (!ticking) return;
    const timer = window.setInterval(() => setMs((v) => v + 100), 100);
    return () => window.clearInterval(timer);
  }, [ticking]);

  const pick = (l: MineLevel) => { setLevel(l); try { localStorage.setItem(LEVEL_KEY, l); } catch { /* ignore */ } };
  const start = (l: MineLevel = level) => { setGame(newMines(l)); setCur(Math.floor(MINE_SIZES[l].h / 2) * MINE_SIZES[l].w + Math.floor(MINE_SIZES[l].w / 2)); setMs(0); setNewBest(false); setPhase('play'); };
  const apply = (next: MineState) => {
    if (next.state === 'won' && game.state === 'play') {
      const secs = Math.max(1, Math.round(ms / 1000));
      const prev = readBest(next.level);
      if (prev === null || secs < prev) { try { localStorage.setItem(bestKey(next.level), String(secs)); } catch { /* ignore */ } setBests(readBests()); setNewBest(true); }
    }
    setGame(next);
  };
  const leave = () => env.replace(pane.id, { kind: 'prompt', target: {} });

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key;
    if (phase === 'menu') {
      const i = MINE_LEVELS.indexOf(level);
      if (k === 'ArrowDown' || k === 'ArrowUp') pick(MINE_LEVELS[(i + (k === 'ArrowDown' ? 1 : MINE_LEVELS.length - 1)) % MINE_LEVELS.length]);
      else if (/^[1-3]$/.test(k)) pick(MINE_LEVELS[Number(k) - 1]);
      else if (k === 'Enter' || k === ' ') start();
      else if (k === 'Escape') leave();
      else return;
      e.preventDefault();
      return;
    }
    if (k === 'Escape') { setPhase('menu'); e.preventDefault(); return; }
    if (game.state !== 'play') {
      if (k === 'Enter' || k === ' ' || k === 'n') { start(game.level); e.preventDefault(); }
      return;
    }
    const x = cur % game.w, y = Math.floor(cur / game.w);
    const move: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1], h: [-1, 0], l: [1, 0], k: [0, -1], j: [0, 1] };
    if (move[k]) {
      const [dx, dy] = move[k];
      setCur(Math.min(game.h - 1, Math.max(0, y + dy)) * game.w + Math.min(game.w - 1, Math.max(0, x + dx)));
    } else if (k === ' ' || k === 'Enter') apply(reveal(game, cur));
    else if (k === 'f' || k === 'F') apply(toggleFlag(game, cur));
    else if (k === 'n') start(game.level);
    else return;
    e.preventDefault();
  };

  const cellText = (i: number): { ch: string; cls: string } => {
    const c = game.cells[i];
    const over = game.state !== 'play';
    if (over && i === game.boom) return { ch: '@', cls: 'term-err' };
    if (c.flag && !c.open) return over && !c.mine ? { ch: 'x', cls: 'term-err' } : { ch: 'F', cls: 'term-warn' };
    if (!c.open) return over && c.mine ? { ch: '*', cls: 'term-err' } : { ch: '#', cls: 'term-dim' };
    if (c.mine) return { ch: '*', cls: 'term-err' };
    return c.n ? { ch: String(c.n), cls: NUM_CLS[c.n] } : { ch: '.', cls: 'term-dim opacity-60' };
  };

  const secs = Math.floor(ms / 1000);
  const best = bests[phase === 'menu' ? level : game.level];
  return (
    <>
      <div className="shrink-0 px-2 flex gap-2 whitespace-nowrap">
        <span><span className="term-dim">{t('term.game.mine.left')} </span><span className="term-warn">{phase === 'play' ? flagsLeft(game) : MINE_SIZES[level].mines}</span></span>
        <span className="flex-1 text-center term-dim truncate">mine · {t(`term.game.diff.${phase === 'menu' ? level : game.level}`)}</span>
        <span>
          <span className="term-dim">{t('term.game.mine.time')} </span><span className="term-accent">{String(secs).padStart(3, '0')}</span>
          <span className="term-dim"> · {t('term.game.best')} </span><span className={newBest ? 'term-ok' : 'term-accent'}>{best === null ? '---' : `${best}s`}</span>
        </span>
      </div>
      <div ref={box} tabIndex={0} onKeyDown={onKeyDown} className="flex-1 min-h-0 overflow-auto outline-none px-2 py-1 flex flex-col items-center justify-center">
        <span ref={measure} aria-hidden className="absolute invisible whitespace-pre">0000000000</span>
        {phase === 'menu' ? (
          <div className="text-center">
            {TITLE.map((l, i) => <div key={i} className="term-accent whitespace-pre">{l}</div>)}
            <div className="mt-2">{t('term.game.mine.tagline')}</div>
            <div className="mt-2 text-left inline-block">
              <div className="term-dim">{t('term.game.difficulty')}</div>
              {MINE_LEVELS.map((l, i) => (
                <div key={l} className={`flex gap-3 cursor-default px-1 ${l === level ? 'term-sel' : ''}`}
                  onMouseDown={(e) => { e.preventDefault(); pick(l); box.current?.focus(); }} onDoubleClick={() => start(l)}>
                  <span className={l === level ? 'term-accent' : 'term-dim'}>{l === level ? '>' : ' '} {i + 1}</span>
                  <span className="w-16">{t(`term.game.diff.${l}`)}</span>
                  <span className="term-dim w-40">{MINE_SIZES[l].w}x{MINE_SIZES[l].h} · {t('term.game.mine.count', { n: MINE_SIZES[l].mines })}</span>
                  <span className="term-dim">{t('term.game.best')} {bests[l] === null ? '---' : `${bests[l]}s`}</span>
                </div>
              ))}
            </div>
            <div className="mt-2"><Kbd>↑</Kbd><Kbd>↓</Kbd> {t('term.game.choose')}  <Kbd>↩</Kbd> {t('term.game.start')}  <Kbd>Esc</Kbd> {t('term.game.exit')}</div>
          </div>
        ) : (
          <>
            <div className="whitespace-pre leading-tight select-none" onContextMenu={(e) => e.preventDefault()}>
              {Array.from({ length: game.h }, (_, y) => (
                <div key={y}>
                  {Array.from({ length: game.w }, (_, x) => {
                    const i = y * game.w + x;
                    const { ch, cls } = cellText(i);
                    const here = i === cur && game.state === 'play';
                    return (
                      <span key={x} className={`cursor-default ${here && fit === 2 ? 'term-sel' : ''}`}
                        onMouseDown={(e) => { e.preventDefault(); box.current?.focus(); setCur(i); if (e.button === 2) apply(toggleFlag(game, i)); else if (e.button === 0) apply(reveal(game, i)); }}>
                        {fit === 3 && (here ? <span className="term-accent">[</span> : ' ')}<span className={cls}>{ch}</span>{fit === 3 ? (here ? <span className="term-accent">]</span> : ' ') : ' '}
                      </span>
                    );
                  })}
                </div>
              ))}
            </div>
            <div className="mt-2 text-center">
              {game.state === 'won' && <div><span className="term-ok">== CLEAR ==</span> {t('term.game.mine.cleared', { s: Math.max(1, Math.round(ms / 1000)) })}{newBest ? <span className="term-ok"> {t('term.game.newBest')}</span> : null}</div>}
              {game.state === 'lost' && <div className="term-err">== BOOM ==</div>}
              {game.state === 'play'
                ? <div className="term-dim"><Kbd>←</Kbd><Kbd>↑</Kbd><Kbd>↓</Kbd><Kbd>→</Kbd> {t('term.game.mine.move')}  <Kbd>Space</Kbd> {t('term.game.mine.open')}  <Kbd>F</Kbd> {t('term.game.mine.flag')}  <Kbd>N</Kbd> {t('term.game.mine.new')}  <Kbd>Esc</Kbd> {t('term.game.menu')}</div>
                : <div className="term-dim"><Kbd>↩</Kbd> {t('term.game.again')}  <Kbd>Esc</Kbd> {t('term.game.menu')}</div>}
            </div>
            {!focused && game.state === 'play' && <div className="term-dim mt-1">-- {t('term.game.paused')} --</div>}
          </>
        )}
      </div>
      {cmdOpen && cmd({ mode: 'cmd', onSubmit: () => setCmdOpen(false), onEscape: () => setCmdOpen(false) })}
    </>
  );
}
