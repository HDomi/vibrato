import { useEffect, useRef, useState } from 'react';
import { t, useLang } from '../../lib/i18n';
import { BLOCK_LEVELS, BRICK_TOP, BRICK_W, launch, LIVES, movePaddle, newBlock, paddleY, step, type BlockLevel, type BlockState } from '../../lib/term/games/block';
import { Kbd } from './text';
import type { BodyProps } from './TermPanes';

const TITLE = [
  '####  #      ###   #### #   #',
  '#   # #     #   # #     #  # ',
  '####  #     #   # #     ###  ',
  '#   # #     #   # #     #  # ',
  '####  #####  ###   #### #   #',
];

const LEVEL_KEY = 'vibe.game.block.level';
const bestKey = (l: BlockLevel) => `vibe.game.block.best.${l}`;
const readLevel = (): BlockLevel => { try { const v = localStorage.getItem(LEVEL_KEY); return (BLOCK_LEVELS as readonly string[]).includes(v ?? '') ? v as BlockLevel : 'easy'; } catch { return 'easy'; } };
const readBest = (l: BlockLevel) => { try { return Number(localStorage.getItem(bestKey(l))) || 0; } catch { return 0; } };
const readBests = () => Object.fromEntries(BLOCK_LEVELS.map((l) => [l, readBest(l)])) as Record<BlockLevel, number>;

/** Board line height in em: everything is placed in ch and em so it sits on the text grid, the ball between cells. */
const LH = 1.25;
const ROW_COLORS = ['term-err', 'term-warn', 'term-ok', 'term-accent'];
const LEFT = new Set(['ArrowLeft', 'a', 'A', 'h']);
const RIGHT = new Set(['ArrowRight', 'd', 'D', 'l']);
const UP = new Set(['ArrowUp', 'w', 'W', 'k']);

/**
 * `game block` (terminal mode): keep the ball in play with the paddle and break every brick. Text only: a `+--+` frame
 * open at the bottom, `[==]` bricks (`[##]` take two hits), a `<=====>` paddle and an `o` ball that moves smoothly
 * between cells. Arrows (A/D, h/l) or the mouse move the paddle; Space, ↑ or a click launches; Space or P pauses.
 * The field takes the window's size when a game starts and pauses while the window lacks the focus.
 */
export function BlockGame({ pane, env, focused, focusTick, cmd }: BodyProps) {
  useLang();
  const box = useRef<HTMLDivElement>(null);
  const board = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLSpanElement>(null);
  const [level, setLevel] = useState<BlockLevel>(readLevel);
  const [bests, setBests] = useState(readBests);
  const [phase, setPhase] = useState<'menu' | 'play'>('menu');
  const game = useRef<BlockState | null>(null);
  const held = useRef({ left: false, right: false });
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
  // One physics step per animation frame (dt capped so a hiccup cannot throw the ball through the paddle).
  useEffect(() => {
    if (!running) { held.current = { left: false, right: false }; return; }
    let raf = 0;
    let last = performance.now();
    const loop = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const cur = game.current;
      if (!cur) return;
      const k = held.current;
      const next = step(cur, dt, k.right === k.left ? 0 : k.right ? 1 : -1);
      game.current = next;
      setFrame((n) => n + 1);
      if (next.state !== 'play') {
        if (next.score > readBest(next.level)) { try { localStorage.setItem(bestKey(next.level), String(next.score)); } catch { /* ignore */ } setBests(readBests()); setNewBest(true); }
        return;
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [running]);

  const charWidth = () => (measure.current ? measure.current.getBoundingClientRect().width / 10 : 0) || 8;
  const pick = (l: BlockLevel) => { setLevel(l); try { localStorage.setItem(LEVEL_KEY, l); } catch { /* ignore */ } };
  const start = (l: BlockLevel = level) => {
    const el = box.current;
    const cw = charWidth();
    const lh = (el ? parseFloat(getComputedStyle(el).fontSize) || 13 : 13) * LH;
    // A frame around the field, a line for the hint below, some padding.
    const w = Math.max(32, Math.min(100, Math.floor((el?.clientWidth ?? 400) / cw) - 4));
    const h = Math.max(14, Math.min(32, Math.floor((el?.clientHeight ?? 300) / lh) - 4));
    game.current = newBlock(w, h, l);
    held.current = { left: false, right: false };
    setPaused(false);
    setNewBest(false);
    setPhase('play');
    setFrame((n) => n + 1);
  };
  const leave = () => env.replace(pane.id, { kind: 'prompt', target: {} });
  const fire = () => { const cur = game.current; if (cur?.serving) { game.current = launch(cur); setPaused(false); setFrame((n) => n + 1); } };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key;
    if (phase === 'menu') {
      const i = BLOCK_LEVELS.indexOf(level);
      if (k === 'ArrowDown' || k === 'ArrowUp') pick(BLOCK_LEVELS[(i + (k === 'ArrowDown' ? 1 : BLOCK_LEVELS.length - 1)) % BLOCK_LEVELS.length]);
      else if (/^[1-3]$/.test(k)) pick(BLOCK_LEVELS[Number(k) - 1]);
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
    if (LEFT.has(k)) { held.current.left = true; e.preventDefault(); return; }
    if (RIGHT.has(k)) { held.current.right = true; e.preventDefault(); return; }
    if ((k === ' ' || UP.has(k)) && cur.serving) { fire(); e.preventDefault(); return; }
    if (k === ' ' || k === 'p' || k === 'P') { setPaused((v) => !v); e.preventDefault(); }
  };
  const onKeyUp = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (LEFT.has(e.key)) held.current.left = false;
    if (RIGHT.has(e.key)) held.current.right = false;
  };
  /** The mouse steers too: the paddle centre follows the pointer across the board. */
  const onMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const cur = game.current, el = board.current;
    if (!running || !cur || !el) return;
    game.current = movePaddle(cur, (e.clientX - el.getBoundingClientRect().left) / charWidth() - 1);
  };

  const cur = game.current;
  const playing = phase === 'play' && !!cur;
  const best = bests[playing ? cur.level : level];
  const at = (x: number, y: number): React.CSSProperties => ({ position: 'absolute', left: `${1 + x}ch`, top: `${(1 + y) * LH}em` });
  return (
    <>
      <div className="shrink-0 px-2 flex gap-2 whitespace-nowrap">
        <span><span className="term-dim">{t('term.game.score')} </span><span className="term-accent">{playing ? cur.score : 0}</span></span>
        <span className="flex-1 text-center term-dim truncate">
          block · {t(`term.game.diff.${playing ? cur.level : level}`)}
          {playing ? <> · {t('term.game.block.stage', { n: cur.stage })} · <span className="term-err">{'o'.repeat(cur.lives)}</span>{'.'.repeat(Math.max(0, LIVES - cur.lives))}</> : null}
        </span>
        <span><span className="term-dim">{t('term.game.best')} </span><span className={newBest ? 'term-ok' : 'term-accent'}>{Math.max(best, playing ? cur.score : 0)}</span></span>
      </div>
      <div ref={box} tabIndex={0} onKeyDown={onKeyDown} onKeyUp={onKeyUp} onBlur={() => { held.current = { left: false, right: false }; }}
        className="flex-1 min-h-0 overflow-hidden outline-none px-2 py-1 flex flex-col items-center justify-center">
        <span ref={measure} aria-hidden className="absolute invisible whitespace-pre">0000000000</span>
        {!playing ? (
          <div className="text-center">
            {TITLE.map((l, i) => <div key={i} className="term-warn whitespace-pre">{l}</div>)}
            <div className="mt-2">{t('term.game.block.tagline')}</div>
            <div className="term-dim">{t('term.game.block.rules', { n: LIVES })}</div>
            <div className="mt-2 text-left inline-block">
              <div className="term-dim">{t('term.game.difficulty')}</div>
              {BLOCK_LEVELS.map((l, i) => (
                <div key={l} className={`flex gap-3 cursor-default px-1 ${l === level ? 'term-sel' : ''}`}
                  onMouseDown={(e) => { e.preventDefault(); pick(l); box.current?.focus(); }} onDoubleClick={() => start(l)}>
                  <span className={l === level ? 'term-accent' : 'term-dim'}>{l === level ? '>' : ' '} {i + 1}</span>
                  <span className="w-16">{t(`term.game.diff.${l}`)}</span>
                  <span className="term-dim w-56">{t(`term.game.block.${l}.desc`)}</span>
                  <span className="term-dim">{t('term.game.best')} {bests[l]}</span>
                </div>
              ))}
            </div>
            <div className="mt-2"><Kbd>↑</Kbd><Kbd>↓</Kbd> {t('term.game.choose')}  <Kbd>↩</Kbd> {t('term.game.start')}  <Kbd>Esc</Kbd> {t('term.game.exit')}</div>
          </div>
        ) : (
          <>
            <div ref={board} className="relative whitespace-pre select-none shrink-0"
              style={{ width: `${cur.w + 2}ch`, height: `${(cur.h + 2) * LH}em`, lineHeight: `${LH}em` }}
              onMouseMove={onMouseMove} onMouseDown={(e) => { e.preventDefault(); box.current?.focus(); fire(); }}>
              <div className="term-dim absolute left-0 top-0">+{'-'.repeat(cur.w)}+</div>
              {Array.from({ length: cur.h }, (_, y) => (
                <div key={y} className="term-dim absolute left-0" style={{ top: `${(1 + y) * LH}em` }}>|{' '.repeat(cur.w)}|</div>
              ))}
              <div className="term-dim absolute left-0" style={{ top: `${(1 + cur.h) * LH}em` }}>+{' '.repeat(cur.w)}+</div>
              {cur.bricks.map((hp, i) => {
                if (hp <= 0) return null;
                const r = Math.floor(i / cur.cols), c = i % cur.cols;
                return <span key={i} style={at(c * BRICK_W, BRICK_TOP + r)} className={ROW_COLORS[r % ROW_COLORS.length]}>{hp > 1 ? '[##]' : '[==]'}</span>;
              })}
              {cur.broken.map((b) => (
                <span key={`b-${b.i}-${b.at}`} style={at((b.i % cur.cols) * BRICK_W, BRICK_TOP + Math.floor(b.i / cur.cols))} className="term-dim">{cur.time - b.at < 0.15 ? ' ** ' : ' .. '}</span>
              ))}
              <span style={at(cur.paddle.x - cur.paddle.w / 2, paddleY(cur))} className={cur.state === 'over' ? 'term-err' : 'term-accent'}>
                {'<' + '='.repeat(Math.max(0, cur.paddle.w - 2)) + '>'}
              </span>
              {cur.state === 'play' && <span style={at(cur.ball.x - 0.5, cur.ball.y - 0.5)} className="term-ok">o</span>}
              {(cur.state !== 'play' || paused || !focused || cur.serving) && (
                <div className="absolute inset-x-0 flex flex-col items-center text-center" style={{ top: `${(1 + BRICK_TOP + cur.rows + 2) * LH}em` }}>
                  <div className="px-2 bg-[var(--term-bg)]">
                    {cur.state === 'over'
                      ? <>
                          <div className="term-err">== GAME OVER ==</div>
                          <div>{t('term.game.score')} <span className="term-accent">{cur.score}</span>{newBest ? <span className="term-ok"> {t('term.game.newBest')}</span> : null}</div>
                          <div className="mt-1"><Kbd>↩</Kbd> {t('term.game.again')}  <Kbd>Esc</Kbd> {t('term.game.menu')}</div>
                        </>
                      : paused || !focused
                        ? <div className="term-dim">-- {t('term.game.paused')} --</div>
                        : <>
                            <div className="term-accent">{t('term.game.block.stage', { n: cur.stage })}</div>
                            <div className="term-dim"><Kbd>Space</Kbd> {t('term.game.block.serve')}</div>
                          </>}
                  </div>
                </div>
              )}
            </div>
            <div className="mt-1 term-dim"><Kbd>←</Kbd><Kbd>→</Kbd> {t('term.game.block.move')}  <Kbd>Space</Kbd> {t('term.game.block.launch')}  <Kbd>P</Kbd> {t('term.game.snake.pause')}  <Kbd>Esc</Kbd> {t('term.game.menu')}</div>
          </>
        )}
      </div>
      {cmdOpen && cmd({ mode: 'cmd', onSubmit: () => setCmdOpen(false), onEscape: () => setCmdOpen(false) })}
    </>
  );
}
