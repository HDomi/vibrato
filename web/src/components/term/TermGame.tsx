import { useEffect, useRef, useState, type ReactNode } from 'react';
import { t, useLang } from '../../lib/i18n';
import { cellWidth, DIFFICULTIES, level, MAX_MISSES, newGame, pace, step, typeWord, type Difficulty, type LangState } from '../../lib/term/games/lang';
import { Kbd } from './text';
import type { BodyProps } from './TermPanes';
import { BlockGame } from './TermBlock';
import { MergeGame } from './TermMerge';
import { MineGame } from './TermMine';
import { PuzzleGame } from './TermPuzzle';
import { SnakeGame } from './TermSnake';
import { SpiderGame } from './TermSpider';

/** Best score per difficulty. Easy is the first version's pace, so its old single best carries over. */
const bestKey = (d: Difficulty) => `vibe.game.lang.best.${d}`;
function readBest(d: Difficulty): number {
  try { return Number(localStorage.getItem(bestKey(d)) ?? (d === 'easy' ? localStorage.getItem('vibe.game.lang.best') : null)) || 0; } catch { return 0; }
}
const writeBest = (d: Difficulty, n: number) => { try { localStorage.setItem(bestKey(d), String(n)); } catch { /* ignore */ } };
const readBests = () => Object.fromEntries(DIFFICULTIES.map((d) => [d, readBest(d)])) as Record<Difficulty, number>;
const DIFF_KEY = 'vibe.game.lang.difficulty';
function readDifficulty(): Difficulty {
  try { const v = localStorage.getItem(DIFF_KEY); return (DIFFICULTIES as readonly string[]).includes(v ?? '') ? v as Difficulty : 'auto'; } catch { return 'auto'; }
}

const TITLE = [
  '#      ###  #   #  ### ',
  '#     #   # ##  # #    ',
  '#     ##### # # # #  ##',
  '#     #   # #  ## #   #',
  '##### #   # #   #  ### ',
];

/** The burst a typed word leaves, frame by frame (each frame: three lines centered on the word). */
const BURST: [string, string, string][] = [
  ['\\ | /', '- * -', '/ | \\'],
  ['\\   |   /', '-   *   -', '/   |   \\'],
  ['.    \'    .', '', '\'    .    \''],
];

/**
 * `game lang` (terminal mode): words fall from above the window; type each and press Enter before it reaches the
 * input line. The start screen picks the difficulty (↑↓, 1-4 or a click). All text: the field is positioned
 * characters, the burst is ASCII, the title is drawn with #. Pauses while the window does not have the focus.
 * Esc: from a game over back to the start screen, from there out of the game (this window's command line).
 */
/** `game <name>`: the game the window was opened with. */
export function GameBody(props: BodyProps) {
  return props.pane.arg === 'mine' ? <MineGame {...props} /> : props.pane.arg === 'snake' ? <SnakeGame {...props} /> : props.pane.arg === 'spider' ? <SpiderGame {...props} /> : props.pane.arg === 'merge' ? <MergeGame {...props} /> : props.pane.arg === 'block' ? <BlockGame {...props} /> : props.pane.arg === 'puzzle' ? <PuzzleGame {...props} /> : <LangGame {...props} />;
}

function LangGame({ pane, env, focused, focusTick, cmd }: BodyProps) {
  useLang();
  const field = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLSpanElement>(null);
  const input = useRef<HTMLInputElement>(null);
  /** An Enter pressed while a Korean syllable was still being composed: fire when it commits. */
  const fireOnCommit = useRef(false);
  const game = useRef<LangState>(newGame());
  const [phase, setPhase] = useState<'ready' | 'play' | 'over'>('ready');
  const [difficulty, setDifficulty] = useState<Difficulty>(readDifficulty);
  const [bests, setBests] = useState(readBests);
  const best = bests[difficulty];
  const [newBest, setNewBest] = useState(false);
  const [value, setValue] = useState('');
  const [, setFrame] = useState(0);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [box, setBox] = useState({ rows: 20, cols: 60, cw: 8, lh: 18 });
  const boxRef = useRef(box);
  boxRef.current = box;
  const name = pane.arg ?? 'lang';

  // Field size in character cells, from one measured character.
  useEffect(() => {
    const el = field.current, m = measure.current;
    if (!el || !m) return;
    const update = () => {
      const cw = m.getBoundingClientRect().width / 10 || 8;
      const lh = m.getBoundingClientRect().height || 18;
      setBox({ rows: Math.max(4, Math.floor(el.clientHeight / lh)), cols: Math.max(10, Math.floor(el.clientWidth / cw)), cw, lh });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const running = phase === 'play' && focused && !cmdOpen;
  // A 10 Hz clock: the burst and "+points" animate on it; the words drop a row each time the pace's fall time adds up.
  useEffect(() => {
    if (!running) return;
    let acc = 0;
    const timer = window.setInterval(() => {
      acc += 100;
      const g = game.current;
      const fall = pace(g.difficulty, g.score).fallMs;
      if (acc >= fall) {
        acc -= fall;
        const b = boxRef.current;
        game.current = step(g, b.rows, b.cols, Date.now());
        if (game.current.over) {
          const { score, difficulty: d } = game.current;
          if (score > readBest(d)) { writeBest(d, score); setBests(readBests()); setNewBest(true); }
          setPhase('over');
        }
      }
      setFrame((n) => n + 1);
    }, 100);
    return () => window.clearInterval(timer);
  }, [running]);

  useEffect(() => { if (focused && !cmdOpen) input.current?.focus(); }, [focused, focusTick, cmdOpen]);
  useEffect(() => {
    const h = (e: Event) => { if ((e as CustomEvent<string>).detail === pane.id) setCmdOpen(true); };
    window.addEventListener('term:cmd', h);
    return () => window.removeEventListener('term:cmd', h);
  }, [pane.id]);

  const start = (d: Difficulty = difficulty) => { game.current = newGame(d); setNewBest(false); setValue(''); setPhase('play'); };
  const pick = (d: Difficulty) => { setDifficulty(d); try { localStorage.setItem(DIFF_KEY, d); } catch { /* ignore */ } };
  const leave = () => env.replace(pane.id, { kind: 'prompt', target: {} });
  const attempt = (text: string): boolean => {
    const r = typeWord(game.current, text, Date.now(), boxRef.current.rows);
    if (!r.hit) return false;
    game.current = r.state;
    setValue('');
    setFrame((n) => n + 1);
    return true;
  };
  /** Enter fires the line at a word (both languages). Korean: an Enter that commits the last syllable fires once it is in. */
  const fire = (text: string) => { if (!attempt(text)) setValue(''); };
  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) { if (e.key === 'Enter' && phase === 'play') fireOnCommit.current = true; return; }
    if (e.key === 'Escape') { e.preventDefault(); if (value) setValue(''); else if (phase === 'over') setPhase('ready'); else leave(); return; }
    if (phase === 'ready') {
      const i = DIFFICULTIES.indexOf(difficulty);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); pick(DIFFICULTIES[(i + (e.key === 'ArrowDown' ? 1 : DIFFICULTIES.length - 1)) % DIFFICULTIES.length]); return; }
      if (/^[1-4]$/.test(e.key)) { e.preventDefault(); pick(DIFFICULTIES[Number(e.key) - 1]); return; }
    }
    if (phase !== 'play') {
      if (e.key === 'Enter') { e.preventDefault(); start(); }
      else if (e.key.length === 1) e.preventDefault();
      return;
    }
    if (e.key === 'Enter') { e.preventDefault(); fire(value); }
    else if (e.key === ' ') e.preventDefault();
  };

  const s = game.current;
  const now = Date.now();
  const { rows, cw, lh } = box;
  const typed = value.trim().toLowerCase();
  const at = (x: number, y: number): React.CSSProperties => ({ position: 'absolute', left: x * cw, top: y * lh, whiteSpace: 'pre' });
  const centered = (x: number, width: number, y: number, line: string): React.CSSProperties => ({ ...at(x + width / 2 - line.length / 2, y) });
  const lastMiss = s.missed[s.missed.length - 1];
  const groundHot = !!lastMiss && now - lastMiss.at < 400;

  let overlay: ReactNode = null;
  if (phase === 'ready') {
    overlay = (
      <>
        {TITLE.map((l, i) => <div key={i} className="term-accent whitespace-pre">{l}</div>)}
        <div className="mt-2">{t('term.game.lang.tagline')}</div>
        <div className="term-dim">{t('term.game.lang.rules', { n: MAX_MISSES })}</div>
        <div className="mt-2 text-left">
          <div className="term-dim">{t('term.game.difficulty')}</div>
          {DIFFICULTIES.map((d, i) => (
            <div key={d} className={`flex gap-3 cursor-default px-1 ${d === difficulty ? 'term-sel' : ''}`}
              onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); pick(d); input.current?.focus(); }}
              onDoubleClick={() => start(d)}>
              <span className={d === difficulty ? 'term-accent' : 'term-dim'}>{d === difficulty ? '>' : ' '} {i + 1}</span>
              <span className="w-16">{t(`term.game.diff.${d}`)}</span>
              <span className="term-dim w-56">{t(`term.game.diff.${d}.desc`)}</span>
              <span className="term-dim">{t('term.game.best')} {bests[d]}</span>
            </div>
          ))}
        </div>
        <div className="mt-2"><Kbd>↑</Kbd><Kbd>↓</Kbd> {t('term.game.choose')}  <Kbd>↩</Kbd> {t('term.game.start')}  <Kbd>Esc</Kbd> {t('term.game.exit')}</div>
      </>
    );
  } else if (phase === 'over') {
    overlay = (
      <>
        <div className="term-err">== GAME OVER ==</div>
        <div className="mt-1">{t('term.game.score')} <span className="term-accent">{s.score}</span></div>
        <div className={newBest ? 'term-ok' : 'term-dim'}>{newBest ? t('term.game.newBest') : `${t('term.game.best')} ${best}`}</div>
        <div className="mt-2"><Kbd>↩</Kbd> {t('term.game.again')}  <Kbd>Esc</Kbd> {t('term.game.menu')}</div>
      </>
    );
  } else if (!focused) {
    overlay = <div className="term-dim">-- {t('term.game.paused')} --</div>;
  }

  return (
    <>
      <div className="shrink-0 px-2 flex gap-2 whitespace-nowrap">
        <span><span className="term-dim">{t('term.game.score')} </span><span className="term-accent">{s.score}</span></span>
        <span className="flex-1 text-center term-dim truncate">
          {name} · {t(`term.game.diff.${phase === 'ready' ? difficulty : s.difficulty}`)}{s.difficulty === 'auto' && phase !== 'ready' ? ` Lv${level(s.score)}` : ''} · miss <span className="term-err">{'x'.repeat(s.misses)}</span>{'.'.repeat(Math.max(0, MAX_MISSES - s.misses))}
        </span>
        <span><span className="term-dim">{t('term.game.best')} </span><span className={newBest ? 'term-ok' : 'term-accent'}>{Math.max(best, s.score)}</span></span>
      </div>
      <div ref={field} className="flex-1 min-h-0 relative overflow-hidden mx-2" onMouseDown={(e) => { e.preventDefault(); input.current?.focus(); }}>
        <span ref={measure} aria-hidden className="absolute invisible whitespace-pre">0000000000</span>
        {s.words.filter((w) => w.y >= 0).map((w) => {
          const danger = w.y >= rows - 2 ? 'term-err' : w.y >= rows - 4 ? 'term-warn' : '';
          const hit = typed && w.text.toLowerCase().startsWith(typed) ? typed.length : 0;
          return (
            <span key={w.id} style={at(w.x, w.y)} className={danger}>
              {hit ? <span className="term-accent underline">{w.text.slice(0, hit)}</span> : null}{w.text.slice(hit)}
            </span>
          );
        })}
        {s.pops.map((p) => {
          const age = now - p.at;
          if (age > 900) return null;
          const width = cellWidth(p.text);
          const frame = age < 120 ? null : BURST[Math.min(BURST.length - 1, Math.floor((age - 120) / 130))];
          return (
            <span key={`pop-${p.id}`}>
              {frame === null
                ? <span style={at(p.x, p.y)} className="term-warn">{'*'.repeat(width)}</span>
                : age < 510 && frame.map((line, i) => line && <span key={i} style={centered(p.x, width, p.y - 1 + i, line)} className={age < 250 ? 'term-warn' : 'term-dim'}>{line}</span>)}
              <span style={at(p.x + width / 2 - 1, p.y - 1 - age / 300)} className="term-ok">+{p.points}</span>
            </span>
          );
        })}
        {s.missed.filter((m) => now - m.at < 1200).map((m) => (
          <span key={`miss-${m.id}`} style={at(m.x, rows - 1)} className="term-err line-through">{m.text}</span>
        ))}
        {overlay && (
          <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
            {overlay}
          </div>
        )}
      </div>
      <div className={`shrink-0 mx-2 overflow-hidden whitespace-nowrap ${groundHot ? 'term-err' : 'term-dim'}`}>{'─'.repeat(400)}</div>
      {cmdOpen
        ? cmd({ mode: 'cmd', onSubmit: () => setCmdOpen(false), onEscape: () => setCmdOpen(false) })
        : (
          <div className="shrink-0 px-2 py-1 flex items-center gap-2">
            <span className="term-ok">&gt;</span>
            <input ref={input} value={value} spellCheck={false} autoCapitalize="off" autoCorrect="off" className="term-input flex-1 min-w-0"
              placeholder={phase === 'play' ? t('term.game.typeHere') : t('term.game.pressEnter')}
              onChange={(e) => setValue(e.target.value)}
              onCompositionEnd={(e) => { if (fireOnCommit.current) { fireOnCommit.current = false; if (phase === 'play') fire(e.currentTarget.value); } }}
              onKeyDown={onKeyDown} />
          </div>
        )}
    </>
  );
}
