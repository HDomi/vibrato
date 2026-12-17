import { useEffect, useRef, useState } from 'react';
import { t, useLang } from '../../lib/i18n';
import {
  MERGE_SIZES, newMerge, settle, slide, topTile, type MergeDir, type MergeSize, type MergeState, type MergeTile,
} from '../../lib/term/games/merge';
import { Kbd } from './text';
import type { BodyProps } from './TermPanes';

const TITLE = [
  '#   # ##### ####   #### #####',
  '## ## #     #   # #     #    ',
  '# # # ####  ####  #  ## #### ',
  '#   # #     #  #  #   # #    ',
  '#   # ##### #   #  #### #####',
];

const SIZE_KEY = 'vibe.game.merge.size';
const bestKey = (n: MergeSize) => `vibe.game.merge.best.${n}`;
const readSize = (): MergeSize => { try { const v = Number(localStorage.getItem(SIZE_KEY)); return (MERGE_SIZES as readonly number[]).includes(v) ? v as MergeSize : 4; } catch { return 4; } };
const readBest = (n: MergeSize) => { try { return Number(localStorage.getItem(bestKey(n))) || 0; } catch { return 0; } };
const readBests = () => Object.fromEntries(MERGE_SIZES.map((n) => [n, readBest(n)])) as Record<MergeSize, number>;
/** The biggest tile ever made on each board. */
const tileKey = (n: MergeSize) => `vibe.game.merge.tile.${n}`;
const readTile = (n: MergeSize) => { try { return Number(localStorage.getItem(tileKey(n))) || 0; } catch { return 0; } };
const readTiles = () => Object.fromEntries(MERGE_SIZES.map((n) => [n, readTile(n)])) as Record<MergeSize, number>;

const KEYS: Record<string, MergeDir> = {
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
  w: 'up', s: 'down', a: 'left', d: 'right', k: 'up', j: 'down', h: 'left', l: 'right',
};

/** Board line height in em: tiles are placed in em and ch so they sit exactly on the text grid. */
const LH = 1.25;

/** Tile colour by value: pairs of values share a terminal colour, the bigger one a stronger fill. */
function look(v: number): { color: string; fill: number; bold: boolean } {
  const step = Math.log2(v);
  if (step >= 11) return { color: 'var(--term-accent)', fill: 38, bold: true };
  const color = ['var(--term-fg)', 'var(--term-accent)', 'var(--term-ok)', 'var(--term-warn)', 'var(--term-err)'][Math.floor((step - 1) / 2)];
  return { color, fill: step % 2 ? 10 : 20, bold: step >= 7 };
}

function Tile({ tile, size, w, h }: { tile: MergeTile; size: number; w: number; h: number }) {
  const x = tile.at % size, y = Math.floor(tile.at / size);
  const { color, fill, bold } = look(tile.v);
  const anim = tile.gone ? 'merge-gone' : tile.born === 'merge' ? 'merge-pop' : tile.born === 'spawn' ? 'merge-spawn' : '';
  return (
    <div className="merge-tile absolute left-0 top-0" style={{
      width: `${w}ch`, height: `${h * LH}em`, zIndex: tile.gone ? 0 : tile.born === 'merge' ? 2 : 1,
      transform: `translate(${1 + x * (w + 1)}ch, ${(1 + y * (h + 1)) * LH}em)`,
    }}>
      <div className={`${anim} w-full h-full flex items-center justify-center`}
        style={{ color, background: `color-mix(in srgb, ${color} ${fill}%, var(--term-bg))`, fontWeight: bold ? 700 : undefined }}>
        {tile.v}
      </div>
    </div>
  );
}

/**
 * `game merge` (terminal mode): slide number tiles and join equal ones on a 4x4, 5x5 or 6x6 board. The board is a
 * `+--+` text grid; tiles are blocks laid on it that slide to their new cell, pop when they join and fade in when
 * new. Cells grow taller and wider when the window has room. Arrows (or WASD / hjkl, or a mouse drag) slide,
 * U undoes the last move, N starts over.
 */
export function MergeGame({ pane, env, focused, focusTick, cmd }: BodyProps) {
  useLang();
  const box = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLSpanElement>(null);
  const [size, setSize] = useState<MergeSize>(readSize);
  const [bests, setBests] = useState(readBests);
  const [tops, setTops] = useState(readTiles);
  const [phase, setPhase] = useState<'menu' | 'play'>('menu');
  const [game, setGame] = useState<MergeState | null>(null);
  const prev = useRef<MergeState | null>(null);
  const [newBest, setNewBest] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [room, setRoom] = useState({ cols: 60, lines: 20 });
  const drag = useRef<{ x: number; y: number } | null>(null);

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

  const pick = (n: MergeSize) => { setSize(n); try { localStorage.setItem(SIZE_KEY, String(n)); } catch { /* ignore */ } };
  const start = (n: MergeSize = size) => {
    prev.current = null;
    setGame(newMerge(n));
    setNewBest(false);
    setPhase('play');
  };
  const leave = () => env.replace(pane.id, { kind: 'prompt', target: {} });

  const move = (dir: MergeDir) => {
    const cur = game;
    if (!cur || cur.state !== 'play') return;
    const next = slide(cur, dir);
    if (next === cur) return;
    prev.current = cur;
    setGame(next);
    if (next.score > readBest(next.size)) {
      try { localStorage.setItem(bestKey(next.size), String(next.score)); } catch { /* ignore */ }
      setBests(readBests());
      setNewBest(true);
    }
    if (topTile(next) > readTile(next.size)) {
      try { localStorage.setItem(tileKey(next.size), String(topTile(next))); } catch { /* ignore */ }
      setTops(readTiles());
    }
  };
  const undo = () => {
    if (!prev.current) return;
    setGame(settle(prev.current));
    prev.current = null;
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key;
    if (phase === 'menu' || !game) {
      const i = MERGE_SIZES.indexOf(size);
      if (k === 'ArrowDown' || k === 'ArrowUp') pick(MERGE_SIZES[(i + (k === 'ArrowDown' ? 1 : MERGE_SIZES.length - 1)) % MERGE_SIZES.length]);
      else if (/^[1-3]$/.test(k)) pick(MERGE_SIZES[Number(k) - 1]);
      else if (k === 'Enter' || k === ' ') start();
      else if (k === 'Escape') leave();
      else return;
      e.preventDefault();
      return;
    }
    if (k === 'Escape') setPhase('menu');
    else if (game.state === 'over' && (k === 'Enter' || k === ' ')) start(game.size);
    else if (k === 'n' || k === 'N') start(game.size);
    else if (k === 'u' || k === 'U' || k === 'z' || k === 'Z' || k === 'Backspace') undo();
    else {
      const dir = KEYS[k] ?? KEYS[k.toLowerCase()];
      if (!dir) return;
      move(dir);
    }
    e.preventDefault();
  };
  const onMouseUp = (e: React.MouseEvent) => {
    const from = drag.current;
    drag.current = null;
    if (!from || phase !== 'play') return;
    const dx = e.clientX - from.x, dy = e.clientY - from.y;
    if (Math.max(Math.abs(dx), Math.abs(dy)) < 24) return;
    move(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up'));
  };

  const cur = phase === 'play' ? game : null;
  const n = cur?.size ?? size;
  // Wide cells (8 characters) when they fit, else 6 (still room for 6 digits); tall cells (3 lines) when they fit.
  const w = room.cols >= n * 9 + 1 ? 8 : 6;
  const h = room.lines >= n * 4 + 1 ? 3 : 1;
  const sep = '+' + `${'-'.repeat(w)}+`.repeat(n);
  const mid = '|' + `${' '.repeat(w)}|`.repeat(n);
  const best = Math.max(bests[n], cur?.score ?? 0);
  return (
    <>
      <div className="shrink-0 px-2 flex gap-2 whitespace-nowrap">
        <span><span className="term-dim">{t('term.game.score')} </span><span className="term-accent">{cur ? cur.score : 0}</span></span>
        <span className="flex-1 text-center term-dim truncate">
          merge · {n}×{n}{cur ? ` · ${t('term.game.merge.top', { n: topTile(cur) })} · ${t('term.game.merge.moves', { n: cur.moves })}` : ''}
        </span>
        <span><span className="term-dim">{t('term.game.best')} </span><span className={newBest ? 'term-ok' : 'term-accent'}>{best}</span></span>
      </div>
      <div ref={box} tabIndex={0} onKeyDown={onKeyDown}
        onMouseDown={(e) => { if (e.button === 0) drag.current = { x: e.clientX, y: e.clientY }; }} onMouseUp={onMouseUp}
        className="flex-1 min-h-0 overflow-hidden outline-none px-2 py-1 flex flex-col items-center justify-center">
        <span ref={measure} aria-hidden className="absolute invisible whitespace-pre">0000000000</span>
        {!cur ? (
          <div className="text-center">
            {TITLE.map((l, i) => <div key={i} className="term-ok whitespace-pre">{l}</div>)}
            <div className="mt-2">{t('term.game.merge.tagline')}</div>
            <div className="term-dim">{t('term.game.merge.rules')}</div>
            <div className="mt-2 text-left inline-block">
              <div className="term-dim">{t('term.game.merge.board')}</div>
              {MERGE_SIZES.map((s, i) => (
                <div key={s} className={`flex gap-3 cursor-default px-1 ${s === size ? 'term-sel' : ''}`}
                  onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); pick(s); box.current?.focus(); }} onDoubleClick={() => start(s)}>
                  <span className={s === size ? 'term-accent' : 'term-dim'}>{s === size ? '>' : ' '} {i + 1}</span>
                  <span className="w-12">{s}×{s}</span>
                  <span className="term-dim w-28">{t('term.game.merge.top', { n: tops[s] })}</span>
                  <span className="term-dim">{t('term.game.best')} {bests[s]}</span>
                </div>
              ))}
            </div>
            <div className="mt-2"><Kbd>↑</Kbd><Kbd>↓</Kbd> {t('term.game.choose')}  <Kbd>↩</Kbd> {t('term.game.start')}  <Kbd>Esc</Kbd> {t('term.game.exit')}</div>
          </div>
        ) : (
          <>
            <div className="relative whitespace-pre select-none" style={{ lineHeight: LH }}>
              {Array.from({ length: n * (h + 1) + 1 }, (_, i) => <div key={i} className="term-dim">{i % (h + 1) ? mid : sep}</div>)}
              {cur.tiles.map((tile) => <Tile key={tile.id} tile={tile} size={n} w={w} h={h} />)}
              {cur.state !== 'play' && (
                <div className="absolute inset-0 z-10 flex flex-col items-center justify-center text-center">
                  <div className="px-2 py-1 bg-[var(--term-bg)]">
                    <div className="term-err">== GAME OVER ==</div>
                    <div>{t('term.game.score')} <span className="term-accent">{cur.score}</span>{newBest ? <span className="term-ok"> {t('term.game.newBest')}</span> : null}</div>
                    <div>{t('term.game.merge.top', { n: topTile(cur) })}</div>
                    <div className="mt-1"><Kbd>↩</Kbd> {t('term.game.again')}  <Kbd>U</Kbd> {t('term.game.merge.undo')}  <Kbd>Esc</Kbd> {t('term.game.menu')}</div>
                  </div>
                </div>
              )}
            </div>
            <div className="mt-1 term-dim">
              <Kbd>←</Kbd><Kbd>↑</Kbd><Kbd>↓</Kbd><Kbd>→</Kbd> {t('term.game.merge.slide')}  <Kbd>U</Kbd> {t('term.game.merge.undo')}  <Kbd>N</Kbd> {t('term.game.mine.new')}  <Kbd>Esc</Kbd> {t('term.game.menu')}
            </div>
          </>
        )}
      </div>
      {cmdOpen && cmd({ mode: 'cmd', onSubmit: () => setCmdOpen(false), onEscape: () => setCmdOpen(false) })}
    </>
  );
}
