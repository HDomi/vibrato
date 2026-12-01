import { useEffect, useRef, useState } from 'react';
import { api, imageSrc, type Entry, type Listing, type TextFile } from '../../lib/api';
import { t, useLang } from '../../lib/i18n';
import { parentDir } from '../../lib/paths';
import { openLightbox } from '../Lightbox';
import { toast } from '../Toast';
import { bytes, KeyHint } from './text';
import { keyLabel } from '../../platform/strings';
import { useList, type BodyProps } from './TermPanes';

/** The head line's key legend: keys, then the `term.files.k.*` label. */
const LIST_KEYS: [string[], string][] = [
  [['↩', '→'], 'open'], [['⌫', '←'], 'up'], [['Space'], 'mark'], [['F2'], 'rename'], [['F7'], 'folder'], [['⇧F4'], 'file'],
  [['F8', 'Del'], 'trash'], [['F5'], 'refresh'], [['⌃H'], 'hidden'], [['⌃Y'], 'copy'], [['⌃O'], 'reveal'],
];
const VIEW_KEYS: [string[], string][] = [[['Esc', '⌫'], 'back'], [['↑', '↓', 'PgUp', 'PgDn'], 'scroll'], [['⌃O'], 'reveal']];

/** "12-01 14:03" this year, else "2025-12-01". */
function when(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return d.getFullYear() === new Date().getFullYear() ? `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}` : `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * Files as an `ls -l` style listing (terminal mode): ↑↓ move, Enter opens a folder or shows a file in place
 * (text with line numbers; a picture opens large), Backspace goes up, and function keys do the file work of the file
 * browser (Midnight Commander style). No bare letters: the line below still takes commands that start with any alias. `arg` is the folder shown, or a file to show (an "open this file" from a plan).
 */
export function TextFilesBody({ pane, env, cmd }: BodyProps) {
  useLang();
  const root = pane.target.project ?? '~';
  const [dir, setDir] = useState(pane.arg || root);
  const [listing, setListing] = useState<Listing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [hidden, setHidden] = useState(false);
  const [view, setView] = useState<{ entry: Entry; text: TextFile | null; error?: string } | null>(null);
  const [marked, setMarked] = useState<string[]>([]);
  const textBox = useRef<HTMLDivElement>(null);
  // A file given as the place to show: list its folder and show it.
  useEffect(() => {
    if (!pane.arg) return;
    void api.stat(pane.arg).then((e) => { if (!e.isDir) { setDir(parentDir(e.path) || root); show(e); } }).catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    let alive = true;
    api.list(dir).then((l) => { if (alive) { setListing(l); setError(null); } }).catch((e: Error) => { if (alive) setError(e.message); });
    return () => { alive = false; };
  }, [dir, tick]);
  useEffect(() => { if (dir !== pane.arg && !view) env.replace(pane.id, { arg: dir }); }, [dir]); // eslint-disable-line react-hooks/exhaustive-deps
  // Marked files are what "> n" sends from this window.
  const firstMark = useRef(true);
  useEffect(() => {
    if (firstMark.current) { firstMark.current = false; return; }
    window.dispatchEvent(new CustomEvent('term:pick', { detail: { paneId: pane.id, entries: (listing?.entries ?? []).filter((e) => marked.includes(e.path) && !e.isDir) } }));
  }, [marked]); // eslint-disable-line react-hooks/exhaustive-deps

  const show = (e: Entry) => {
    if (e.kind === 'image') { openLightbox(imageSrc(e.path, e.ext), e.name); return; }
    setView({ entry: e, text: null });
    api.text(e.path).then((x) => setView((v) => (v?.entry.path === e.path ? { ...v, text: x } : v))).catch((err: Error) => setView((v) => (v?.entry.path === e.path ? { ...v, error: err.message } : v)));
  };
  const refresh = () => setTick((n) => n + 1);
  const fail = (e: Error) => env.note(pane.id, e.message, 'error');
  const entries = (listing?.entries ?? []).filter((e) => hidden || !e.hidden);
  const list = useList(entries.map((e) => ({
    key: e.path,
    onOpen: () => (e.isDir ? setDir(e.path) : show(e)),
    cells: (
      <>
        <span className={`w-2 shrink-0 ${marked.includes(e.path) ? 'term-warn' : ''}`}>{marked.includes(e.path) ? '*' : ' '}</span>
        <span className={`min-w-0 flex-1 truncate ${e.isDir ? 'term-accent' : ''} ${e.hidden ? 'opacity-60' : ''}`}>{e.name}{e.isDir ? '/' : ''}</span>
        <span className="term-dim w-14 shrink-0 text-right">{e.isDir ? '-' : bytes(e.size)}</span>
        <span className="term-dim w-24 shrink-0 text-right">{when(e.mtime)}</span>
      </>
    ),
  })), env, pane.id);

  const selected = () => entries.find((x) => x.path === list.selected?.key);
  const onKey = (e: React.KeyboardEvent<HTMLElement>, value: string) => {
    if (value) return false;
    const ctrl = e.ctrlKey && !e.metaKey && !e.altKey;
    if (view) {
      const el = textBox.current;
      if (e.key === 'Escape' || e.key === 'Backspace' || e.key === 'F3') { setView(null); return true; }
      if (el) {
        const page = el.clientHeight * 0.9;
        if (e.key === 'ArrowDown') { el.scrollBy({ top: 20 }); return true; }
        if (e.key === 'ArrowUp') { el.scrollBy({ top: -20 }); return true; }
        if (e.key === 'PageDown' || (ctrl && e.key === 'd')) { el.scrollBy({ top: page }); return true; }
        if (e.key === 'PageUp' || (ctrl && e.key === 'u')) { el.scrollBy({ top: -page }); return true; }
        if (e.key === 'Home') { el.scrollTop = 0; return true; }
        if (e.key === 'End') { el.scrollTop = el.scrollHeight; return true; }
      }
      if (ctrl && e.key === 'o') { void api.open(view.entry.path, 'finder').catch(fail); return true; }
      return false;
    }
    const cur = selected();
    if (e.key === 'Backspace' || e.key === 'ArrowLeft') { if (listing?.parent) setDir(listing.parent); return true; }
    if ((e.key === 'ArrowRight' || e.key === 'F3') && cur) { if (cur.isDir) setDir(cur.path); else show(cur); return true; }
    if (e.key === ' ' && cur) { setMarked((m) => (m.includes(cur.path) ? m.filter((x) => x !== cur.path) : [...m, cur.path])); return true; }
    if (e.key === 'F2' && cur) { const name = window.prompt(t('term.files.rename'), cur.name); if (name && name !== cur.name) api.fsRename(cur.path, name).then(refresh).catch(fail); return true; }
    if ((e.key === 'Delete' || e.key === 'F8') && (cur || marked.length)) {
      const paths = marked.length ? marked : [cur!.path];
      if (window.confirm(t('term.files.trashConfirm', { n: paths.length }))) api.fsTrash(paths).then(() => { setMarked([]); refresh(); }).catch(fail);
      return true;
    }
    if (e.key === 'F7' || (e.key === 'F4' && e.shiftKey)) {
      const folder = e.key === 'F7';
      const name = window.prompt(t(folder ? 'term.files.newFolder' : 'term.files.newFile'));
      if (name) (folder ? api.fsMkdir(dir, name) : api.fsCreate(dir, name)).then(refresh).catch(fail);
      return true;
    }
    if (e.key === 'F5') { refresh(); return true; }
    if (ctrl && e.key === 'h') { setHidden((v) => !v); return true; }
    if (ctrl && e.key === 'y' && cur) { void navigator.clipboard.writeText(cur.path); toast(t('term.files.copied')); return true; }
    if (ctrl && e.key === 'o' && cur) { void api.open(cur.path, 'finder').catch(fail); return true; }
    return list.onKey(e as React.KeyboardEvent<HTMLInputElement>, value);
  };

  const lines = view?.text && !view.text.binary ? view.text.content.split('\n') : null;
  const width = lines ? String(lines.length).length : 0;
  return (
    <>
      <div className="shrink-0 px-2 pt-0.5 flex gap-2 items-start">
        <span className="term-accent truncate shrink-0 max-w-[60%]" title={view ? view.entry.path : listing?.path ?? dir}>{view ? view.entry.path : listing?.path ?? dir}</span>
        <span className="term-dim min-w-0 flex flex-wrap gap-x-2">
          {(view ? VIEW_KEYS : LIST_KEYS).map(([keys, label]) => <KeyHint key={label} keys={keys.map(keyLabel)} label={t(`term.files.k.${label}`)} />)}
        </span>
      </div>
      {view ? (
        <div ref={textBox} className="flex-1 min-h-0 overflow-auto px-2 pb-1 whitespace-pre" tabIndex={-1}>
          {view.error ? <div className="term-err">{view.error}</div>
            : !view.text ? <div className="term-dim">{t('term.loading')}</div>
            : view.text.binary ? <div className="term-dim">{t('term.files.binary', { size: bytes(view.text.size) })}</div>
            : (
              <>
                {lines!.map((l, i) => <div key={i}><span className="term-dim select-none">{String(i + 1).padStart(width)} </span>{l}</div>)}
                {view.text.truncated && <div className="term-warn">{t('term.files.truncated')}</div>}
              </>
            )}
        </div>
      ) : error ? <div className="flex-1 px-2 term-err">{error}</div>
        : listing === null ? <div className="flex-1 px-2 term-dim">{t('term.loading')}</div>
        : entries.length ? list.view : <div className="flex-1 px-2 term-dim">{t('term.files.empty')}</div>}
      {cmd({ mode: 'cmd', onSubmit: () => {}, onKey, onEscape: () => setView(null) })}
    </>
  );
}
