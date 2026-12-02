import { useEffect, useRef, useState } from 'react';
import { t, useLang } from '../../lib/i18n';
import { newSnake, SNAKE_LEVELS, step, stepMs, turn, type SnakeDir, type SnakeLevel, type SnakeState } from '../../lib/term/games/snake';
import { Kbd } from './text';
import type { BodyProps } from './TermPanes';

const TITLE = [
  ' #### #   #  ###  #   # #####',
  '#     ##  # #   # #  #  #    ',
  ' ###  # # # ##### ###   #### ',
  '    # #  ## #   # #  #  #    ',
  '####  #   # #   # #   # #####',
];

const LEVEL_KEY = 'vibe.game.snake.level';
const bestKey = (l: SnakeLevel) => `vibe.game.snake.best.${l}`;
const readLevel = (): SnakeLevel => { try { const v = localStorage.getItem(LEVEL_KEY); return (SNAKE_LEVELS as readonly string[]).includes(v ?? '') ? v as SnakeLevel : 'easy'; } catch { return 'easy'; } };
const readBest = (l: SnakeLevel) => { try { return Number(localStorage.getItem(bestKey(l))) || 0; } catch { return 0; } };
const readBests = () => Object.fromEntries(SNAKE_LEVELS.map((l) => [l, readBest(l)])) as Record<SnakeLevel, number>;

const KEYS: Record<string, SnakeDir> = {
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
  w: 'up', s: 'down', a: 'left', d: 'right', k: 'up', j: 'down', h: 'left', l: 'right',
};

/**
 * `game snake` (terminal mode): steer the snake to the food. Text only: a `+--+` frame, `@` head, `o` body,
 * `*` food; every cell is two characters wide so the board looks square. The board takes the window's size when a
 * game starts. Arrows (or WASD / hjkl) steer, Space pauses; it also pauses while the window lacks the focus.
 */
export function SnakeGame({ pane, env, focused, focusTick, cmd }: BodyProps) {
  useLang();
  const box = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLSpanElement>(null);
  const [level, setLevel] = useState<SnakeLevel>(readLevel);
  const [bests, setBests] = useState(readBests);
  const [phase, setPhase] = useState<'menu' | 'play'>('menu');
  const game = useRef<SnakeState | null>(null);
  const [, setFrame] = useState(0);
  const [paused, setPaused] = useState(false);
  const [newBest, setNewBest] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);

  useEffect(() => { if (focused && !cmdOpen) box.current?.focus(); }, [focused, focusTick, cmdOpen]);
  useEffect(() => {
    const h = (e: Event) => { if ((e as CustomEvent<string>).detail === pane.id) setCmdOpen(true); };
    window.addEventListener('term:cmd', h);
    return () => window.removeEventListener('term:cmd', h);
  }, [pane.id]);

  const g = game.current;
  const running = phase === 'play' && !!g && g.state === 'play' && !paused && focused && !cmdOpen;
  // One step per stepMs; the timeout is set again after each step so the snake speeds up as it eats.
  useEffect(() => {
    if (!running) return;
    let timer = 0;
    const tick = () => {
      const cur = game.current;
      if (!cur) return;
      const next = step(cur);
      game.current = next;
      if (next.state !== 'play') {
        if (next.score > readBest(next.level)) { try { localStorage.setItem(bestKey(next.level), String(next.score)); } catch { /* ignore */ } setBests(readBests()); setNewBest(true); }
      } else timer = window.setTimeout(tick, stepMs(next));
      setFrame((n) => n + 1);
    };
    timer = window.setTimeout(tick, stepMs(game.current!));
    return () => window.clearTimeout(timer);
  }, [running]);

  const pick = (l: SnakeLevel) => { setLevel(l); try { localStorage.setItem(LEVEL_KEY, l); } catch { /* ignore */ } };
  const start = (l: SnakeLevel = level) => {
    const el = box.current, m = measure.current;
    const cw = m ? m.getBoundingClientRect().width / 10 || 8 : 8;
    const lh = m ? m.getBoundingClientRect().height || 18 : 18;
    // Two characters a cell, a frame around, a line for the hint below.
    const w = Math.max(10, Math.min(40, Math.floor(((el?.clientWidth ?? 400) / cw - 4) / 2)));
    const h = Math.max(8, Math.min(24, Math.floor((el?.clientHeight ?? 300) / lh) - 4));
    game.current = newSnake(w, h, l);
    setPaused(false);
    setNewBest(false);
    setPhase('play');
    setFrame((n) => n + 1);
  };
  const leave = () => env.replace(pane.id, { kind: 'prompt', target: {} });

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key;
    if (phase === 'menu') {
      const i = SNAKE_LEVELS.indexOf(level);
      if (k === 'ArrowDown' || k === 'ArrowUp') pick(SNAKE_LEVELS[(i + (k === 'ArrowDown' ? 1 : SNAKE_LEVELS.length - 1)) % SNAKE_LEVELS.length]);
      else if (/^[1-3]$/.test(k)) pick(SNAKE_LEVELS[Number(k) - 1]);
      else if (k === 'Enter' || k === ' ') start();
      else if (k === 'Escape') leave();
      else return;
      e.preventDefault();
      return;
    }
    const cur = game.current;
    if (k === 'Escape') { setPhase('menu'); e.preventDefault(); return; }
    if (!cur) return;
    if (cur.state !== 'play') {
      if (k === 'Enter' || k === ' ') { start(cur.level); e.preventDefault(); }
      return;
    }
    if (k === ' ' || k === 'p') { setPaused((v) => !v); e.preventDefault(); return; }
    const dir = KEYS[k] ?? KEYS[k.toLowerCase()];
    if (dir) {
      game.current = turn(cur, dir);
      if (paused) setPaused(false);
      e.preventDefault();
    }
  };

  const cur = game.current;
  const best = bests[phase === 'menu' || !cur ? level : cur.level];
  return (
    <>
      <div className="shrink-0 px-2 flex gap-2 whitespace-nowrap">
        <span><span className="term-dim">{t('term.game.score')} </span><span className="term-accent">{phase === 'play' && cur ? cur.score : 0}</span></span>
        <span className="flex-1 text-center term-dim truncate">
          snake · {t(`term.game.diff.${phase === 'play' && cur ? cur.level : level}`)}{phase === 'play' && cur ? ` · ${t('term.game.snake.length', { n: cur.body.length })}` : ''}
        </span>
        <span><span className="term-dim">{t('term.game.best')} </span><span className={newBest ? 'term-ok' : 'term-accent'}>{Math.max(best, phase === 'play' && cur ? cur.score : 0)}</span></span>
      </div>
      <div ref={box} tabIndex={0} onKeyDown={onKeyDown} className="flex-1 min-h-0 overflow-hidden outline-none px-2 py-1 flex flex-col items-center justify-center">
        <span ref={measure} aria-hidden className="absolute invisible whitespace-pre">0000000000</span>
        {phase === 'menu' || !cur ? (
          <div className="text-center">
            {TITLE.map((l, i) => <div key={i} className="term-ok whitespace-pre">{l}</div>)}
            <div className="mt-2">{t('term.game.snake.tagline')}</div>
            <div className="mt-2 text-left inline-block">
              <div className="term-dim">{t('term.game.difficulty')}</div>
              {SNAKE_LEVELS.map((l, i) => (
                <div key={l} className={`flex gap-3 cursor-default px-1 ${l === level ? 'term-sel' : ''}`}
                  onMouseDown={(e) => { e.preventDefault(); pick(l); box.current?.focus(); }} onDoubleClick={() => start(l)}>
                  <span className={l === level ? 'term-accent' : 'term-dim'}>{l === level ? '>' : ' '} {i + 1}</span>
                  <span className="w-16">{t(`term.game.diff.${l}`)}</span>
                  <span className="term-dim w-52">{t(`term.game.snake.${l}.desc`)}</span>
                  <span className="term-dim">{t('term.game.best')} {bests[l]}</span>
                </div>
              ))}
            </div>
            <div className="mt-2"><Kbd>↑</Kbd><Kbd>↓</Kbd> {t('term.game.choose')}  <Kbd>↩</Kbd> {t('term.game.start')}  <Kbd>Esc</Kbd> {t('term.game.exit')}</div>
          </div>
        ) : (
          <>
            <div className="relative whitespace-pre leading-tight select-none">
              <div className="term-dim">+{'-'.repeat(cur.w * 2)}+</div>
              {Array.from({ length: cur.h }, (_, y) => {
                const row: React.ReactNode[] = [];
                for (let x = 0; x < cur.w; x++) {
                  const i = y * cur.w + x;
                  const part = cur.body.indexOf(i);
                  if (part === 0) row.push(<span key={x} className={cur.state === 'over' ? 'term-err' : 'term-accent'}>@ </span>);
                  else if (part > 0) row.push(<span key={x} className="term-ok">o </span>);
                  else if (i === cur.food) row.push(<span key={x} className="term-warn">* </span>);
                  else row.push('  ');
                }
                return <div key={y}><span className="term-dim">|</span>{row}<span className="term-dim">|</span></div>;
              })}
              <div className="term-dim">+{'-'.repeat(cur.w * 2)}+</div>
              {(cur.state !== 'play' || paused || !focused) && (
                <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
                  <div className="px-2 bg-[var(--term-bg)]">
                    {cur.state === 'over' && <div className="term-err">== GAME OVER ==</div>}
                    {cur.state === 'won' && <div className="term-ok">== FULL BOARD ==</div>}
                    {cur.state !== 'play'
                      ? <>
                          <div>{t('term.game.score')} <span className="term-accent">{cur.score}</span>{newBest ? <span className="term-ok"> {t('term.game.newBest')}</span> : null}</div>
                          <div className="mt-1"><Kbd>↩</Kbd> {t('term.game.again')}  <Kbd>Esc</Kbd> {t('term.game.menu')}</div>
                        </>
                      : <div className="term-dim">-- {t('term.game.paused')} --</div>}
                  </div>
                </div>
              )}
            </div>
            <div className="mt-1 term-dim"><Kbd>←</Kbd><Kbd>↑</Kbd><Kbd>↓</Kbd><Kbd>→</Kbd> {t('term.game.snake.steer')}  <Kbd>Space</Kbd> {t('term.game.snake.pause')}  <Kbd>Esc</Kbd> {t('term.game.menu')}</div>
          </>
        )}
      </div>
      {cmdOpen && cmd({ mode: 'cmd', onSubmit: () => setCmdOpen(false), onEscape: () => setCmdOpen(false) })}
    </>
  );
}
