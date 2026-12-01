import { useEffect, useState, type ReactNode } from 'react';

/**
 * Text-only building blocks for terminal mode windows, so every pane reads like a real terminal:
 *  - no icons, pictures of icons, rounded boxes, cards, progress bars or background fills (the selection row aside);
 *  - state is written as text: [x] done, [>] working, [ ] to do, [-] skipped, removed lines struck through;
 *  - colors come only from the --term-* variables (term-dim / term-accent / term-ok / term-warn / term-err);
 *  - tight: a pane body is px-2 py-1, lines follow each other without gaps, one blank line between blocks;
 *  - anything clickable is plain text in brackets or underlined on hover ([y] allow, a path), and has a key where
 *    the pane can take one;
 *  - keys are shown as square keycaps (<Kbd>), so a legend reads at a glance.
 */

const FRAMES = ['|', '/', '-', '\\'];

/** An ASCII spinner, like a CLI's. */
export function Spin({ className = 'term-warn' }: { className?: string }) {
  const [i, setI] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setI((n) => (n + 1) % FRAMES.length), 120);
    return () => window.clearInterval(timer);
  }, []);
  return <span className={`${className} inline-block w-[1ch] text-center`}>{FRAMES[i]}</span>;
}

/** A clickable piece of text (no button look). */
export function Act({ onClick, title, className = 'term-accent', disabled, children }: { onClick: () => void; title?: string; className?: string; disabled?: boolean; children: ReactNode }) {
  return (
    <button type="button" title={title} disabled={disabled} onClick={(e) => { e.stopPropagation(); onClick(); }}
      className={`${className} p-0 bg-transparent hover:underline disabled:opacity-40 disabled:no-underline`}>{children}</button>
  );
}

/** "── title ─────" across the pane, with optional text at the right end. */
export function Rule({ children, right }: { children?: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex items-center gap-1 term-dim whitespace-nowrap overflow-hidden">
      <span>──</span>
      {children && <span className="shrink-0">{children}</span>}
      <span className="flex-1 overflow-hidden">{'─'.repeat(400)}</span>
      {right && <span className="shrink-0">{right}</span>}
    </div>
  );
}

/** "[x]" / "[>]" / "[ ]" / "[-]" for a checklist line. */
export function Mark({ state }: { state: 'done' | 'now' | 'todo' | 'skipped' | 'failed' }) {
  const text = state === 'done' ? '[x]' : state === 'now' ? '[>]' : state === 'skipped' ? '[-]' : state === 'failed' ? '[!]' : '[ ]';
  const cls = state === 'done' ? 'term-ok' : state === 'now' || state === 'skipped' ? 'term-warn' : state === 'failed' ? 'term-err' : 'term-dim';
  return <span className={`${cls} shrink-0`}>{text}</span>;
}

/** "12s", "3m 4s", "1h 2m". */
export function dur(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor(s / 60) % 60}m`;
}

/** "1.2K", "34M" for sizes in bytes. */
export function bytes(n: number): string {
  if (n < 1024) return `${n}B`;
  const units = ['K', 'M', 'G', 'T'];
  let v = n / 1024, u = 0;
  while (v >= 1024 && u < units.length - 1) { v /= 1024; u++; }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)}${units[u]}`;
}

/** One key as a square keycap ("⌃S", "↩", "F2"). */
export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="term-kbd">{children}</kbd>;
}

/** Keys first, then what they do: <Kbd>↩</Kbd><Kbd>→</Kbd> open. */
export function KeyHint({ keys, label, className }: { keys: string[]; label?: ReactNode; className?: string }) {
  return (
    <span className={`whitespace-nowrap ${className ?? ''}`}>
      {keys.map((k, i) => <Kbd key={i}>{k}</Kbd>)}{label ? <> {label}</> : null}
    </span>
  );
}

/** A token that names a key (not a typed command like "main" or "fr 2"). */
const KEY_TOKEN = /^(?:[⌘⌥⇧⌃]+.+|Ctrl\+.+|Alt\+.+|Shift\+.+|[↩⏎⌫⌦↑↓←→]+|.*[←↑→↓]|Enter|Esc|Tab|Space|Home|End|PgUp|PgDn|Del|F\d{1,2}|[a-z0-9]|\d…\d|\d⏎)$/;

/**
 * A key legend written as text ("⌘N · ⌘W", "↑ ↓ · Enter · 2⏎", "⇧⌘↩ · main") with every key in a keycap and the
 * rest (commands, words) left as text.
 */
export function KeyText({ text }: { text: string }) {
  const parts = text.split(' · ');
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1 gap-y-0.5">
      {parts.map((part, i) => (
        <span key={i} className="inline-flex items-center gap-0.5">
          {i > 0 && <span className="term-dim mr-0.5">·</span>}
          {part.split(' ').map((tok, j) => (KEY_TOKEN.test(tok) ? <Kbd key={j}>{tok}</Kbd> : <span key={j} className="term-accent">{tok}</span>))}
        </span>
      ))}
    </span>
  );
}
