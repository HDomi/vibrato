import { useEffect, useRef, useState } from 'react';
import { t, useLang } from '../../lib/i18n';
import {
  autoTarget, canDeal, cardText, COLUMNS, deal, dealsLeft, hint, isRed, isRun, move, newSpider, runStart, SETS, SPIDER_LEVELS, SUIT_CHARS,
  type Card, type SpiderLevel, type SpiderMove, type SpiderState,
} from '../../lib/term/games/spider';
import { Kbd } from './text';
import type { BodyProps } from './TermPanes';

const TITLE = [
  ' #### ####  ##### ####  ##### #### ',
  '#     #   #   #   #   # #     #   #',
  ' ###  ####    #   #   # ####  #### ',
  '    # #       #   #   # #     #  # ',
  '####  #     ##### ####  ##### #   #',
];

const LEVEL_KEY = 'vibe.game.spider.level';
const bestKey = (l: SpiderLevel) => `vibe.game.spider.best.${l}`;
const readLevel = (): SpiderLevel => { try { const v = localStorage.getItem(LEVEL_KEY); return (SPIDER_LEVELS as readonly string[]).includes(v ?? '') ? v as SpiderLevel : 'easy'; } catch { return 'easy'; } };
const readBest = (l: SpiderLevel): number | null => { try { const v = localStorage.getItem(bestKey(l)); return v === null ? null : Number(v); } catch { return null; } };
const readBests = () => Object.fromEntries(SPIDER_LEVELS.map((l) => [l, readBest(l)])) as Record<SpiderLevel, number | null>;

/** Undo steps kept. */
const HISTORY = 300;

interface Spot { col: number; row: number }

/** Where the cursor sits in a column: the head of its movable run (0 when empty). */
const headOf = (s: SpiderState, col: number): Spot => ({ col, row: Math.min(runStart(s, col), Math.max(0, s.cols[col].length - 1)) });

/**
 * `game spider` (terminal mode): Spider patience. Text only: `A♠` .. `K♥` face up (hearts and diamonds red), `##`
 * face down, `__` an empty column. ←→ (or 1-9, 0) pick the column, ↑↓ how much of its run, Space picks up and puts
 * down, Enter moves the run to the best place, D deals, U undoes, H hints. A click picks up, a click elsewhere puts
 * down, a double click moves to the best place, a click on the stock deals.
 */
export function SpiderGame({ pane, env, focused, focusTick, cmd }: BodyProps) {
  useLang();
  const box = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLSpanElement>(null);
  const [level, setLevel] = useState<SpiderLevel>(readLevel);
  const [bests, setBests] = useState(readBests);
  const [phase, setPhase] = useState<'menu' | 'play'>('menu');
  const [game, setGame] = useState<SpiderState>(() => newSpider(readLevel()));
  const history = useRef<SpiderState[]>([]);
  const [cur, setCur] = useState<Spot>({ col: 0, row: 0 });
  const [held, setHeld] = useState<Spot | null>(null);
  const [tip, setTip] = useState<SpiderMove | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [newBest, setNewBest] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [wide, setWide] = useState(true);

  useEffect(() => { if (focused && !cmdOpen) box.current?.focus(); }, [focused, focusTick, cmdOpen]);
  useEffect(() => {
    const h = (e: Event) => { if ((e as CustomEvent<string>).detail === pane.id) setCmdOpen(true); };
    window.addEventListener('term:cmd', h);
    return () => window.removeEventListener('term:cmd', h);
  }, [pane.id]);
  // Five characters a column when the table fits the window, else four.
  useEffect(() => {
    const el = box.current, m = measure.current;
    if (!el || !m) return;
    const update = () => { const cw = m.getBoundingClientRect().width / 10 || 8; setWide(Math.floor(el.clientWidth / cw) >= COLUMNS * 5 + 4); };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const pick = (l: SpiderLevel) => { setLevel(l); try { localStorage.setItem(LEVEL_KEY, l); } catch { /* ignore */ } };
  const start = (l: SpiderLevel = level) => {
    const g = newSpider(l);
    history.current = [];
    setGame(g); setCur(headOf(g, 0)); setHeld(null); setTip(null); setMsg(null); setNewBest(false); setPhase('play');
  };
  const leave = () => env.replace(pane.id, { kind: 'prompt', target: {} });

  /** Takes a new table (keeping the old one for undo), keeps the cursor on a real card, records a win. */
  const apply = (next: SpiderState | null, failMsg: string, cursorCol = cur.col): boolean => {
    if (!next) { setMsg(failMsg); return false; }
    history.current = [...history.current.slice(-(HISTORY - 1)), game];
    setGame(next); setCur(headOf(next, cursorCol)); setHeld(null); setTip(null); setMsg(null);
    if (next.won && !game.won) {
      const prev = readBest(next.level);
      if (prev === null || next.score > prev) { try { localStorage.setItem(bestKey(next.level), String(next.score)); } catch { /* ignore */ } setBests(readBests()); setNewBest(true); }
    }
    return true;
  };
  const drop = (from: Spot, to: number) => apply(move(game, { from: from.col, row: from.row, to }), t('term.game.spider.noFit'), to);
  const auto = (at: Spot) => {
    if (!isRun(game, at.col, at.row)) { setMsg(t('term.game.spider.notRun')); return; }
    const to = autoTarget(game, at.col, at.row);
    if (to === null) { setMsg(t('term.game.spider.noPlace')); return; }
    drop(at, to);
  };
  const dealNow = () => apply(deal(game), game.stock.length ? t('term.game.spider.fillFirst') : t('term.game.spider.stockEmpty'));
  const undo = () => {
    const prev = history.current.pop();
    if (!prev) { setMsg(t('term.game.spider.noUndo')); return; }
    // Undoing costs a point, like a move.
    setGame({ ...prev, score: Math.min(prev.score, game.score) - 1 });
    setCur(headOf(prev, Math.min(cur.col, COLUMNS - 1))); setHeld(null); setTip(null); setMsg(null);
  };
  const showHint = () => {
    const h = hint(game);
    setHeld(null);
    if (!h) { setTip(null); setMsg(canDeal(game) ? t('term.game.spider.hintDeal') : t('term.game.spider.noHint')); return; }
    setTip(h); setCur({ col: h.from, row: h.row }); setMsg(null);
  };
  /** Space or a click: pick up the run at `at`, or put the held run down on its column. */
  const press = (at: Spot) => {
    if (held) {
      if (held.col === at.col) { setHeld(null); setMsg(null); return; }
      drop(held, at.col);
      return;
    }
    if (!isRun(game, at.col, at.row)) { setMsg(t('term.game.spider.notRun')); return; }
    setHeld(at); setTip(null); setMsg(null);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key;
    if (phase === 'menu') {
      const i = SPIDER_LEVELS.indexOf(level);
      if (k === 'ArrowDown' || k === 'ArrowUp') pick(SPIDER_LEVELS[(i + (k === 'ArrowDown' ? 1 : SPIDER_LEVELS.length - 1)) % SPIDER_LEVELS.length]);
      else if (/^[1-3]$/.test(k)) pick(SPIDER_LEVELS[Number(k) - 1]);
      else if (k === 'Enter' || k === ' ') start();
      else if (k === 'Escape') leave();
      else return;
      e.preventDefault();
      return;
    }
    if (k === 'Escape') { if (held) { setHeld(null); setMsg(null); } else setPhase('menu'); e.preventDefault(); return; }
    if (game.won) {
      if (k === 'Enter' || k === ' ' || k === 'n' || k === 'N') { start(game.level); e.preventDefault(); }
      return;
    }
    const col = cur.col;
    if (k === 'ArrowLeft' || k === 'ArrowRight') setCur(headOf(game, (col + (k === 'ArrowRight' ? 1 : COLUMNS - 1)) % COLUMNS));
    else if (/^[0-9]$/.test(k)) {
      const to = k === '0' ? 9 : Number(k) - 1;
      if (held) drop(held, to); else setCur(headOf(game, to));
    } else if (k === 'ArrowUp') { if (isRun(game, col, cur.row - 1)) setCur({ col, row: cur.row - 1 }); }
    else if (k === 'ArrowDown') { if (cur.row < game.cols[col].length - 1) setCur({ col, row: cur.row + 1 }); }
    else if (k === ' ') press(cur);
    else if (k === 'Enter') { if (held) press(cur); else auto(cur); }
    else if (k === 'd' || k === 'D') dealNow();
    else if (k === 'u' || k === 'U' || k === 'z' || k === 'Z' || k === 'Backspace') undo();
    else if (k === 'h' || k === 'H' || k === '?') showHint();
    else if (k === 'n' || k === 'N') start(game.level);
    else return;
    e.preventDefault();
  };

  const width = wide ? 5 : 4;
  const cardCls = (c: Card) => (!c.up ? 'term-dim' : isRed(c.suit) ? 'term-err' : '');
  const best = bests[phase === 'menu' ? level : game.level];
  const deals = dealsLeft(game);

  const column = (col: number) => {
    const cards = game.cols[col];
    const here = col === cur.col;
    const holding = held?.col === col;
    const target = !!held && here && held.col !== col;
    const tipFrom = tip?.from === col, tipTo = tip?.to === col;
    return (
      <div key={col} style={{ width: `${width}ch` }} className="shrink-0 cursor-default"
        onMouseDown={(e) => { e.preventDefault(); box.current?.focus(); if (held) drop(held, col); else setCur(headOf(game, col)); }}>
        <div className={`text-center ${here ? 'term-accent' : 'term-dim'}`}>{here ? `>${(col + 1) % 10}` : (col + 1) % 10}</div>
        {cards.length === 0 && (
          <div className={`whitespace-pre ${target ? 'term-sel' : ''} ${tipTo ? 'term-ok' : 'term-dim'}`}>{' __'}</div>
        )}
        {cards.map((c, row) => {
          const inHeld = holding && row >= held!.row;
          const inCursor = !held && here && row >= cur.row;
          const inTip = (tipFrom && row >= tip!.row) || (tipTo && row === cards.length - 1);
          const last = row === cards.length - 1;
          const cls = [
            inHeld ? 'term-warn underline' : inTip ? 'term-ok underline' : cardCls(c),
            inCursor || inHeld || (target && last) ? 'term-sel' : '',
          ].join(' ');
          return (
            <div key={row} className={`whitespace-pre ${cls}`}
              onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); box.current?.focus(); if (e.button !== 0) return; setCur({ col, row }); press({ col, row }); }}
              onDoubleClick={(e) => { e.stopPropagation(); setHeld(null); auto({ col, row }); }}>
              {c.up ? cardText(c).padStart(3) : ' ##'}
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <>
      <div className="shrink-0 px-2 flex gap-2 whitespace-nowrap">
        <span>
          <span className="term-dim">{t('term.game.score')} </span><span className="term-accent">{phase === 'play' ? game.score : '---'}</span>
          <span className="term-dim"> · {t('term.game.spider.moves')} </span><span className="term-accent">{phase === 'play' ? game.moves : 0}</span>
        </span>
        <span className="flex-1 text-center term-dim truncate">spider · {t(`term.game.diff.${phase === 'menu' ? level : game.level}`)}</span>
        <span><span className="term-dim">{t('term.game.best')} </span><span className={newBest ? 'term-ok' : 'term-accent'}>{best === null ? '---' : best}</span></span>
      </div>
      <div ref={box} tabIndex={0} onKeyDown={onKeyDown} className="flex-1 min-h-0 overflow-auto outline-none px-2 py-1 flex flex-col items-center">
        <span ref={measure} aria-hidden className="absolute invisible whitespace-pre">0000000000</span>
        {phase === 'menu' ? (
          <div className="text-center my-auto">
            {TITLE.map((l, i) => <div key={i} className="term-accent whitespace-pre">{l}</div>)}
            <div className="mt-2">{t('term.game.spider.tagline')}</div>
            <div className="term-dim">{t('term.game.spider.rules')}</div>
            <div className="mt-2 text-left inline-block">
              <div className="term-dim">{t('term.game.difficulty')}</div>
              {SPIDER_LEVELS.map((l, i) => (
                <div key={l} className={`flex gap-3 cursor-default px-1 ${l === level ? 'term-sel' : ''}`}
                  onMouseDown={(e) => { e.preventDefault(); pick(l); box.current?.focus(); }} onDoubleClick={() => start(l)}>
                  <span className={l === level ? 'term-accent' : 'term-dim'}>{l === level ? '>' : ' '} {i + 1}</span>
                  <span className="w-16">{t(`term.game.diff.${l}`)}</span>
                  <span className="term-dim w-40">{t(`term.game.spider.${l}.desc`)}</span>
                  <span className="term-dim">{t('term.game.best')} {bests[l] === null ? '---' : bests[l]}</span>
                </div>
              ))}
            </div>
            <div className="mt-2"><Kbd>↑</Kbd><Kbd>↓</Kbd> {t('term.game.choose')}  <Kbd>↩</Kbd> {t('term.game.start')}  <Kbd>Esc</Kbd> {t('term.game.exit')}</div>
          </div>
        ) : (
          <div className="select-none" onContextMenu={(e) => e.preventDefault()}>
            <div className="flex gap-2 whitespace-pre mb-1">
              <span className={`cursor-default ${canDeal(game) ? 'term-accent' : 'term-dim'}`}
                onMouseDown={(e) => { e.preventDefault(); box.current?.focus(); dealNow(); }}>
                {t('term.game.spider.stock')} {deals ? '[##]'.repeat(deals) : '--'}
              </span>
              <span className="flex-1" />
              <span>
                <span className="term-dim">{t('term.game.spider.sets')} </span>
                {game.done.map((s, i) => <span key={i} className={isRed(s) ? 'term-err' : ''}>K{SUIT_CHARS[s]} </span>)}
                <span className="term-dim">{game.done.length}/{SETS}</span>
              </span>
            </div>
            <div className="flex">{Array.from({ length: COLUMNS }, (_, col) => column(col))}</div>
            <div className="mt-2 text-center">
              {game.won && <div><span className="term-ok">== CLEAR ==</span> {t('term.game.spider.cleared', { n: game.moves })}{newBest ? <span className="term-ok"> {t('term.game.newBest')}</span> : null}</div>}
              {msg && <div className="term-warn">{msg}</div>}
              {game.won
                ? <div className="term-dim"><Kbd>↩</Kbd> {t('term.game.again')}  <Kbd>Esc</Kbd> {t('term.game.menu')}</div>
                : (
                  <div className="term-dim">
                    <Kbd>←</Kbd><Kbd>→</Kbd> {t('term.game.spider.column')}  <Kbd>↑</Kbd><Kbd>↓</Kbd> {t('term.game.spider.run')}  <Kbd>Space</Kbd> {held ? t('term.game.spider.drop') : t('term.game.spider.pick')}  <Kbd>↩</Kbd> {t('term.game.spider.auto')}
                    <br />
                    <Kbd>D</Kbd> {t('term.game.spider.deal')}  <Kbd>U</Kbd> {t('term.game.spider.undo')}  <Kbd>H</Kbd> {t('term.game.spider.hint')}  <Kbd>N</Kbd> {t('term.game.mine.new')}  <Kbd>Esc</Kbd> {held ? t('term.game.spider.cancel') : t('term.game.menu')}
                  </div>
                )}
            </div>
          </div>
        )}
      </div>
      {cmdOpen && cmd({ mode: 'cmd', onSubmit: () => setCmdOpen(false), onEscape: () => setCmdOpen(false) })}
    </>
  );
}
