import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react';
import { api, type Backlog, type BacklogItem, type GitBranch, type GitCommit, type GitCommitFile, type GitFile, type GitStatus, type RunInfo, type RunScript } from '../../lib/api';
import { t, useLang } from '../../lib/i18n';
import { pollWhileActive } from '../../lib/poll';
import { findErrors, type LogLine } from '../../lib/runLog';
import { fencedTerminalText } from '../../lib/textSearch';
import { EMPTY_BACKLOG } from '../../lib/backlog';
import { ago } from '../../lib/term/rows';
import type { PermissionModeId } from '../../lib/agent';
import type { BodyProps } from './TermPanes';
import { keyLabel } from '../../platform/strings';
import { Act, Mark, Rule, Spin, dur, Kbd } from './text';

/*
 * Text-only git / run / backlog windows for terminal mode (rules in ./text.tsx).
 * Keys reach a pane through its command line: while the line is empty, the body takes list moves
 * (↑↓, Ctrl+J/K, Home/End, PgUp/PgDn, Ctrl+D/U), Enter, Esc, Delete and its Ctrl actions (see Action).
 */

type KeyEv = ReactKeyboardEvent<HTMLInputElement>;

/** New cursor for a list-movement key, or null when the key is not one. */
function moveKey(e: KeyEv, cur: number, count: number): number | null {
  if (e.altKey || e.metaKey || e.shiftKey) return null;
  const last = Math.max(0, count - 1);
  const c = e.ctrlKey, k = e.key;
  if ((!c && k === 'ArrowDown') || (c && k === 'j')) return Math.min(cur + 1, last);
  if ((!c && k === 'ArrowUp') || (c && k === 'k')) return Math.max(cur - 1, 0);
  if (!c && k === 'Home') return 0;
  if (!c && k === 'End') return last;
  if ((!c && k === 'PageDown') || (c && k === 'd')) return Math.min(cur + 10, last);
  if ((!c && k === 'PageUp') || (c && k === 'u')) return Math.max(cur - 10, 0);
  return null;
}

/** Scrolls a text view (diff, output) with the list keys; true when the key was one. */
function scrollKey(e: KeyEv, el: HTMLElement | null): boolean {
  if (!el || e.altKey || e.metaKey || e.shiftKey) return false;
  const line = parseFloat(getComputedStyle(el).lineHeight) || 18;
  const c = e.ctrlKey, k = e.key;
  let dy: number | null = null;
  if ((!c && k === 'ArrowDown') || (c && k === 'j')) dy = line * 2;
  else if ((!c && k === 'ArrowUp') || (c && k === 'k')) dy = -line * 2;
  else if ((!c && k === 'PageDown') || (c && k === 'd')) dy = el.clientHeight - line;
  else if ((!c && k === 'PageUp') || (c && k === 'u')) dy = -(el.clientHeight - line);
  else if (!c && k === 'Home') dy = -el.scrollHeight;
  else if (!c && k === 'End') dy = el.scrollHeight;
  if (dy === null) return false;
  el.scrollBy({ top: dy });
  return true;
}

const plain = (e: KeyEv) => !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
const isDelete = (e: KeyEv) => (e.key === 'Delete' || e.key === 'Backspace') && plain(e);

/**
 * A pane action: a keycap and a label on the head line (⌃S stage, clickable).
 * Keys are never bare letters (the command line starts with project aliases): only Ctrl+letter,
 * Enter, Esc, Delete/Backspace, F-keys. Ctrl+C (interrupt), Ctrl+J/K/D/U (list moves), Ctrl+P/N
 * (command history) and Ctrl+V/Z/H/I/M (editing, terminal equivalents) are left alone.
 */
interface Action { key: string; label: string; hit: (e: KeyEv) => boolean; run: () => void }

/** Ctrl+<ch>, shown as ⌃<CH> (keyLabel turns it into Ctrl+ off macOS). */
const ctrl = (ch: string, label: string, run: () => void): Action => ({
  key: `⌃${ch.toUpperCase()}`, label, run,
  hit: (e) => e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === ch,
});
const enter = (label: string, run: () => void): Action => ({ key: '↩', label, run, hit: (e) => e.key === 'Enter' && plain(e) });
const esc = (label: string, run: () => void): Action => ({ key: 'esc', label, run, hit: (e) => e.key === 'Escape' && plain(e) });
const del = (label: string, run: () => void): Action => ({ key: '⌫', label, run, hit: isDelete });
const fkey = (n: number, label: string, run: () => void): Action => ({ key: `F${n}`, label, run, hit: (e) => e.key === `F${n}` && plain(e) });

/** Runs the first action whose key this is; true when one ran. */
function runAction(actions: Action[], e: KeyEv): boolean {
  const a = actions.find((x) => x.hit(e));
  if (!a) return false;
  a.run();
  return true;
}

/** Gives the keyboard back to the pane's command line. */
function focusCmd(paneId: string) {
  document.querySelector<HTMLInputElement>(`[data-term-cmd="${CSS.escape(paneId)}"] input`)?.focus();
}

/** Last `n` non-empty lines of a command's output. */
const tail = (s: string, n: number) => s.split('\n').map((l) => l.trimEnd()).filter(Boolean).slice(-n).join('\n');

/** A list row: highlighted when selected, scrolled into view when it becomes selected. */
function Line({ sel, onPick, onOpen, wrap, children }: { sel: boolean; onPick: () => void; onOpen?: () => void; wrap?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (sel) ref.current?.scrollIntoView({ block: 'nearest' }); }, [sel]);
  return (
    <div ref={ref} onClick={onPick} onDoubleClick={onOpen}
      className={`flex gap-2 cursor-default ${wrap ? 'items-start' : 'whitespace-nowrap'} ${sel ? 'term-sel' : ''}`}>{children}</div>
  );
}

/** An inline text field on its own line (`label input`): Enter submits (⌘/Ctrl+Enter passes `alt`), Esc cancels. */
function Entry({ label, value, onChange, onSubmit, onCancel, onKey, placeholder, inputRef, autoFocus = true }: {
  label: string; value: string; onChange: (v: string) => void; onSubmit: (v: string, alt: boolean) => void; onCancel: () => void;
  /** Extra keys taken first; true when used. */
  onKey?: (e: KeyEv) => boolean;
  placeholder?: string; inputRef?: RefObject<HTMLInputElement | null>; autoFocus?: boolean;
}) {
  return (
    <div className="flex items-center gap-2">
      <span className="term-accent shrink-0 whitespace-pre">{label}</span>
      <input ref={inputRef} autoFocus={autoFocus} value={value} spellCheck={false} autoCapitalize="off" autoCorrect="off" placeholder={placeholder}
        className="term-input flex-1 min-w-0" onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (onKey?.(e)) { e.preventDefault(); return; }
          if (e.key === 'Enter') { e.preventDefault(); onSubmit(value, e.metaKey || e.ctrlKey); }
          else if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
        }} />
    </div>
  );
}

/** Unified diff as colored text: + term-ok, - term-err, @@ term-accent, headers dim. */
function DiffText({ text }: { text: string }) {
  if (!text.trim()) return <div className="term-dim">{t('git.noChanges')}</div>;
  return (
    <>
      {text.replace(/\n$/, '').split('\n').map((l, i) => {
        const cls = l.startsWith('+++') || l.startsWith('---') || l.startsWith('diff ') || l.startsWith('index ') ? 'term-dim'
          : l.startsWith('+') ? 'term-ok' : l.startsWith('-') ? 'term-err' : l.startsWith('@@') ? 'term-accent' : '';
        return <div key={i} className={`whitespace-pre ${cls}`}>{l || ' '}</div>;
      })}
    </>
  );
}

/** The pane's head: what is going on, then its actions as clickable `[key label]` text (wraps in narrow panes). */
function Head({ paneId, actions, children }: { paneId: string; actions: Action[]; children?: ReactNode }) {
  return (
    <div className="shrink-0 px-2 pt-1 flex flex-wrap gap-x-2 term-dim">
      {children}
      {actions.map((a) => (
        <Act key={a.key + a.label} className="term-dim whitespace-nowrap" onClick={() => { focusCmd(paneId); a.run(); }}>
          <Kbd>{keyLabel(a.key)}</Kbd> {a.label}
        </Act>
      ))}
    </div>
  );
}

// ================================================================ git

const PAGE = 30;

type GitView =
  | { v: 'status' }
  | { v: 'diff'; path: string }
  | { v: 'log' }
  | { v: 'commit'; commit: GitCommit }
  | { v: 'cdiff'; commit: GitCommit; path: string }
  | { v: 'branches' };

/** Has changes not in the index (untracked included). */
const hasUnstaged = (f: GitFile) => !f.staged || f.worktree !== ' ';

/** `git status`, diffs, log, branches and remote ops of the pane's project, as text. */
export function TextGitBody({ pane, env, cmd }: BodyProps) {
  useLang();
  const cwd = pane.target.project ?? null;
  const cwdRef = useRef(cwd);
  cwdRef.current = cwd;
  const note = (text: string, tone: 'info' | 'error' = 'info') => env.note(pane.id, text, tone);
  const [st, setSt] = useState<GitStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<GitView>({ v: 'status' });
  const viewRef = useRef(view);
  viewRef.current = view;
  const [cur, setCur] = useState({ status: 0, log: 0, commit: 0, branches: 0 });
  const setC = (k: keyof typeof cur, i: number) => setCur((c) => ({ ...c, [k]: i }));
  const [busy, setBusy] = useState<string | null>(null);
  const busyRef = useRef(false);
  const [ask, setAsk] = useState<'commit' | 'branch' | null>(null);
  const [msg, setMsg] = useState('');
  const [branchName, setBranchName] = useState('');
  const [suggesting, setSuggesting] = useState(false);
  const [diff, setDiff] = useState<{ staged: string | null; unstaged: string | null } | null>(null);
  const [diffTick, setDiffTick] = useState(0);
  const [log, setLog] = useState<GitCommit[]>([]);
  const logRef = useRef(log);
  logRef.current = log;
  const [hasMore, setHasMore] = useState(false);
  const loadingMore = useRef(false);
  const [files, setFiles] = useState<{ files: GitCommitFile[]; error?: string } | null>(null);
  const [cdiff, setCdiff] = useState<string | null>(null);
  const [branches, setBranches] = useState<GitBranch[] | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const statusKey = useRef('');

  const loadLog = useCallback((skip: number) => {
    const c = cwdRef.current;
    if (!c) return;
    if (skip > 0) { if (loadingMore.current) return; loadingMore.current = true; }
    api.gitLog(c, skip, PAGE).then((r) => {
      if (cwdRef.current !== c) return;
      if (skip > 0) {
        setLog((prev) => { const seen = new Set(prev.map((x) => x.hash)); return [...prev, ...r.commits.filter((x) => !seen.has(x.hash))]; });
        setHasMore(r.hasMore);
        return;
      }
      // First page unchanged (same commits and refs): keep the pages already loaded.
      const old = logRef.current;
      if (old.length >= r.commits.length && r.commits.every((x, i) => old[i]?.hash === x.hash && old[i].refs.join('\n') === x.refs.join('\n'))) {
        if (old.length === r.commits.length) setHasMore(r.hasMore);
        return;
      }
      setLog(r.commits); setHasMore(r.hasMore);
    }).catch((e: Error) => { if (cwdRef.current === c) note(e.message, 'error'); })
      .finally(() => { if (skip > 0) loadingMore.current = false; });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const loadBranches = useCallback(() => {
    const c = cwdRef.current;
    if (!c) return;
    api.gitBranches(c).then((b) => { if (cwdRef.current === c) setBranches(b); }).catch(() => { if (cwdRef.current === c) setBranches([]); });
  }, []);

  const refresh = useCallback(() => {
    const c = cwdRef.current;
    if (!c) return;
    api.gitStatus(c).then((s) => {
      if (cwdRef.current !== c) return;
      setError(null);
      const key = JSON.stringify(s);
      if (key !== statusKey.current) { statusKey.current = key; setSt(s); }
    }).catch((e: Error) => { if (cwdRef.current === c) setError(e.message); });
    const v = viewRef.current.v;
    if (v === 'log') loadLog(0);
    if (v === 'branches') loadBranches();
    // The open diff can change while its status line does not.
    if (v === 'diff') setDiffTick((n) => n + 1);
  }, [loadLog, loadBranches]);

  // A new project: start over.
  useEffect(() => {
    statusKey.current = ''; busyRef.current = false; loadingMore.current = false;
    setSt(null); setError(null); setView({ v: 'status' }); setCur({ status: 0, log: 0, commit: 0, branches: 0 }); setBusy(null);
    setAsk(null); setMsg(''); setLog([]); setHasMore(false); setBranches(null); setFiles(null); setCdiff(null);
  }, [cwd]);
  useEffect(() => {
    if (!cwd) return;
    refresh();
    return pollWhileActive(refresh, 8000);
  }, [cwd, refresh]);

  const allFiles = st?.files ?? [];
  const staged = allFiles.filter((f) => f.staged);
  const sc = Math.min(cur.status, Math.max(0, allFiles.length - 1));
  const selFile = allFiles[sc];
  const diffFile = view.v === 'diff' ? allFiles.find((f) => f.path === view.path) : undefined;
  const diffKey = diffFile ? `${diffFile.index}${diffFile.worktree}${diffFile.untracked}` : '';

  // Staged and unstaged diff of the file open from the status list.
  useEffect(() => {
    if (view.v !== 'diff' || !cwd) { setDiff(null); return; }
    const f = diffFile;
    let alive = true;
    const want = { staged: !!f?.staged, unstaged: !!f && hasUnstaged(f) };
    Promise.all([want.staged ? api.gitDiff(cwd, view.path, true) : null, want.unstaged ? api.gitDiff(cwd, view.path, false) : null])
      .then(([a, b]) => { if (alive) setDiff({ staged: a, unstaged: b }); })
      .catch((e: Error) => { if (alive) setDiff({ staged: null, unstaged: e.message }); });
    return () => { alive = false; };
  }, [cwd, view, diffTick, diffKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Files of the commit open from the log.
  const openHash = view.v === 'commit' || view.v === 'cdiff' ? view.commit.hash : null;
  useEffect(() => {
    if (!openHash || !cwd) { setFiles(null); return; }
    let alive = true;
    setFiles(null); setC('commit', 0);
    api.gitCommitFiles(cwd, openHash).then((f) => { if (alive) setFiles({ files: f }); }).catch((e: Error) => { if (alive) setFiles({ files: [], error: e.message }); });
    return () => { alive = false; };
  }, [cwd, openHash]); // eslint-disable-line react-hooks/exhaustive-deps
  const cdiffPath = view.v === 'cdiff' ? view.path : null;
  useEffect(() => {
    if (!openHash || !cdiffPath || !cwd) { setCdiff(null); return; }
    let alive = true;
    setCdiff(null);
    api.gitCommitDiff(cwd, openHash, cdiffPath).then((d) => { if (alive) setCdiff(d); }).catch((e: Error) => { if (alive) setCdiff(e.message); });
    return () => { alive = false; };
  }, [cwd, openHash, cdiffPath]);

  // Infinite log: the next page when the cursor nears the end.
  useEffect(() => {
    if (view.v === 'log' && hasMore && cur.log >= log.length - 5) loadLog(log.length);
  }, [view.v, hasMore, cur.log, log.length, loadLog]);

  // Text views start at the top.
  useEffect(() => { if (view.v === 'diff' || view.v === 'cdiff') box.current?.scrollTo({ top: 0 }); }, [view]);

  /** One git operation at a time; status is refreshed after it. */
  const op = (label: string, fn: (c: string) => Promise<unknown>) => {
    const c = cwd;
    if (!c || busyRef.current) return;
    busyRef.current = true; setBusy(label);
    fn(c).catch((e: Error) => { if (cwdRef.current === c) note(e.message, 'error'); })
      .finally(() => { if (cwdRef.current === c) { busyRef.current = false; setBusy(null); refresh(); } });
  };
  const toggleStage = (f: GitFile | undefined) => {
    if (!f) return;
    const add = hasUnstaged(f);
    op(add ? 'add' : 'reset', (c) => api.gitStage(c, [f.path], add ? 'add' : 'reset'));
  };
  const stageAll = () => {
    const unstaged = allFiles.filter(hasUnstaged);
    if (unstaged.length) op('add', (c) => api.gitStage(c, unstaged.map((f) => f.path), 'add'));
    else if (staged.length) op('reset', (c) => api.gitStage(c, staged.map((f) => f.path), 'reset'));
  };
  const discard = (f: GitFile | undefined) => {
    if (!f) return;
    if (f.untracked || f.worktree === ' ') { note(t('term.tools.git.noDiscard'), 'error'); return; }
    if (!window.confirm(t('git.confirmDiscard', { n: 1 }))) return;
    op('checkout', (c) => api.gitStage(c, [f.path], 'discard'));
  };
  const startCommit = () => {
    if (!staged.length) { note(t('term.tools.git.nothingStaged'), 'error'); return; }
    setAsk('commit');
  };
  const commit = (text: string, push: boolean) => {
    const message = text.trim();
    if (!message) return;
    if (!staged.length) { note(t('term.tools.git.nothingStaged'), 'error'); return; }
    op('commit', async (c) => {
      const r = await api.gitCommit(c, message);
      if (cwdRef.current !== c) return;
      note(tail(r.output, 3) || (r.ok ? t('git.ok') : t('git.failed')), r.ok ? 'info' : 'error');
      if (!r.ok) return;
      setMsg(''); setAsk(null); focusCmd(pane.id);
      if (push) {
        setBusy('push');
        const p = await api.gitRemote(c, 'push');
        if (cwdRef.current === c) note(`push: ${p.ok ? t('git.ok') : t('git.failed')} ${tail(p.output, 1)}`, p.ok ? 'info' : 'error');
      }
    });
  };
  // Commit message from the staged diff, written by the local CLI following the repo's conventions.
  const suggest = () => {
    const c = cwd;
    if (!c || suggesting) return;
    if (!staged.length) { note(t('git.suggestNothing'), 'error'); return; }
    setSuggesting(true);
    api.gitSuggestMessage(c).then((r) => { if (cwdRef.current === c) { setMsg(r.message); setAsk('commit'); } })
      .catch((e: Error) => { if (cwdRef.current === c) note(e.message, 'error'); })
      .finally(() => setSuggesting(false));
  };
  const remote = (which: 'fetch' | 'pull' | 'push') => op(which, async (c) => {
    const r = await api.gitRemote(c, which);
    if (cwdRef.current === c) note(`${which}: ${r.ok ? t('git.ok') : t('git.failed')} ${tail(r.output, 1)}`, r.ok ? 'info' : 'error');
  });
  const checkout = (name: string, create = false) => op('checkout', async (c) => {
    const r = await api.gitCheckout(c, name, create);
    if (cwdRef.current !== c) return;
    note(tail(r.output, 2) || (r.ok ? t('git.ok') : t('git.failed')), r.ok ? 'info' : 'error');
    if (r.ok) { setAsk(null); setBranchName(''); setView({ v: 'status' }); focusCmd(pane.id); }
  });
  const openLog = () => { setView({ v: 'log' }); loadLog(0); };
  const openBranches = () => { setView({ v: 'branches' }); setBranches(null); loadBranches(); };

  // Branches: current first, then the other local ones, then remote ones.
  const branchRows = useMemo(() => {
    const b = branches ?? [];
    return [...b.filter((x) => !x.remote && x.current), ...b.filter((x) => !x.remote && !x.current), ...b.filter((x) => x.remote)];
  }, [branches]);
  const lc = Math.min(cur.log, Math.max(0, log.length - 1));
  const fileList = files?.files ?? [];
  const fc = Math.min(cur.commit, Math.max(0, fileList.length - 1));
  const bc = Math.min(cur.branches, Math.max(0, branchRows.length - 1));

  const back: GitView | null = view.v === 'status' ? null
    : view.v === 'commit' ? { v: 'log' }
    : view.v === 'cdiff' ? { v: 'commit', commit: view.commit }
    : { v: 'status' };

  // This view's actions first, then the ones every view has. Each also shows on the head line.
  const own: Action[] = [];
  const selBranch = branchRows[bc];
  if (view.v === 'status' && selFile) own.push(enter(t('term.tools.git.act.diff'), () => setView({ v: 'diff', path: selFile.path })));
  if (view.v === 'log' && log[lc]) own.push(enter(t('term.tools.git.act.files'), () => setView({ v: 'commit', commit: log[lc] })));
  if (view.v === 'commit' && fileList[fc]) own.push(enter(t('term.tools.git.act.diff'), () => setView({ v: 'cdiff', commit: view.commit, path: fileList[fc].path })));
  if (view.v === 'branches' && selBranch && !selBranch.current) own.push(enter(t('term.tools.git.act.checkout'), () => checkout(selBranch.name)));
  if (back) own.push(esc(t('term.tools.act.back'), () => setView(back)));
  const target = view.v === 'status' ? selFile : view.v === 'diff' ? diffFile : undefined;
  if (target) {
    own.push(ctrl('s', hasUnstaged(target) ? t('term.tools.git.act.stage') : t('term.tools.git.act.unstage'), () => toggleStage(target)));
    if (!target.untracked && target.worktree !== ' ') own.push(del(t('term.tools.git.act.discard'), () => discard(target)));
  }
  if (view.v === 'status' && allFiles.length) own.push(ctrl('a', allFiles.some(hasUnstaged) ? t('term.tools.git.act.stageAll') : t('term.tools.git.act.unstageAll'), stageAll));
  if (view.v === 'branches') own.push(ctrl('a', t('term.tools.git.act.newBranch'), () => setAsk('branch')));
  const actions: Action[] = [
    ...own,
    ctrl('o', t('term.tools.git.act.commit'), startCommit),
    ctrl('g', t('term.tools.git.act.suggest'), suggest),
    ctrl('y', 'push', () => remote('push')),
    ctrl('e', 'pull', () => remote('pull')),
    ctrl('t', 'fetch', () => remote('fetch')),
    ctrl('l', view.v === 'log' ? t('term.tools.git.act.status') : t('term.tools.git.act.log'), () => { if (view.v === 'log') setView({ v: 'status' }); else openLog(); }),
    ctrl('b', view.v === 'branches' ? t('term.tools.git.act.status') : t('term.tools.git.act.branches'), () => { if (view.v === 'branches') setView({ v: 'status' }); else openBranches(); }),
    ctrl('r', t('term.tools.act.refresh'), refresh),
  ];

  const onKey = (e: KeyEv, value: string): boolean => {
    if (value || !cwd || e.nativeEvent.isComposing) return false;
    if (e.key === 'Escape' && ask) { setAsk(null); return true; }
    if (view.v === 'diff' || view.v === 'cdiff') { if (scrollKey(e, box.current)) return true; }
    else {
      const [at, count, k] = view.v === 'status' ? [sc, allFiles.length, 'status' as const]
        : view.v === 'log' ? [lc, log.length, 'log' as const]
        : view.v === 'commit' ? [fc, fileList.length, 'commit' as const]
        : [bc, branchRows.length, 'branches' as const];
      const m = moveKey(e, at, count);
      if (m !== null) { setC(k, m); return true; }
    }
    return runAction(actions, e);
  };

  /** While a message or branch name is typed: what its keys do (clickable as well). */
  const entryActions: Action[] = ask === 'commit' ? [
    enter(t('term.tools.git.act.commit'), () => commit(msg, false)),
    { key: '⌘↩', label: t('term.tools.git.act.commitPush'), hit: () => false, run: () => commit(msg, true) },
    ctrl('g', t('term.tools.git.act.suggest'), suggest),
    esc(t('term.tools.act.close'), () => setAsk(null)),
  ] : ask === 'branch' ? [
    enter(t('term.tools.git.act.create'), () => { if (branchName.trim()) checkout(branchName.trim(), true); }),
    esc(t('term.tools.act.cancel'), () => setAsk(null)),
  ] : [];

  if (!cwd) return (<><div className="flex-1 px-2 py-1 term-dim">{t('git.openProject')}</div>{cmd({ mode: 'cmd', onSubmit: () => {} })}</>);

  const pick = (k: keyof typeof cur, i: number) => () => { setC(k, i); focusCmd(pane.id); };
  let content: ReactNode;
  if (st && !st.repo) content = <div className="term-dim">{t('git.notRepo')}</div>;
  else if (!st) content = error ? <div className="term-err whitespace-pre-wrap">{error}</div> : <div className="term-dim">{t('term.loading')}</div>;
  else if (view.v === 'status') {
    const ahead = [st.ahead ? t('term.tools.git.ahead', { n: st.ahead }) : '', st.behind ? t('term.tools.git.behind', { n: st.behind }) : ''].filter(Boolean).join(', ');
    content = (
      <>
        <div className="flex gap-2 whitespace-nowrap">
          <span className="truncate">{st.branch ? t('term.tools.git.onBranch', { branch: st.branch }) : t('term.tools.git.detached')}</span>
          {ahead && <span className="term-warn shrink-0">[{ahead}]</span>}
        </div>
        {error && <div className="term-err whitespace-pre-wrap">{error}</div>}
        {allFiles.length === 0 ? <div className="term-dim">{t('term.tools.git.clean')}</div> : (
          <>
            <div className="term-dim">{t('term.tools.git.summary', { staged: staged.length, unstaged: allFiles.filter(hasUnstaged).length })}</div>
            {allFiles.map((f, i) => (
              <Line key={f.path} sel={i === sc} onPick={pick('status', i)} onOpen={() => setView({ v: 'diff', path: f.path })}>
                <span className="shrink-0 whitespace-pre">
                  {f.untracked ? <span className="term-err">??</span> : <><span className="term-ok">{f.index || ' '}</span><span className="term-err">{f.worktree || ' '}</span></>}
                </span>
                <span className="min-w-0 truncate" title={f.path}>{f.path}</span>
              </Line>
            ))}
          </>
        )}
      </>
    );
  } else if (view.v === 'diff') {
    content = (
      <>
        <div className="term-accent truncate">{view.path}</div>
        {!diffFile ? <div className="term-dim">{t('git.noChanges')}</div> : !diff ? <div className="term-dim">{t('term.loading')}</div> : (
          <>
            {diff.staged !== null && <><Rule>{t('term.tools.git.staged')}</Rule><DiffText text={diff.staged} /></>}
            {diff.unstaged !== null && <><Rule>{diffFile.untracked ? t('term.tools.git.untracked') : t('term.tools.git.unstaged')}</Rule><DiffText text={diff.unstaged} /></>}
          </>
        )}
      </>
    );
  } else if (view.v === 'log') {
    content = (
      <>
        {log.length === 0 ? <div className="term-dim">{t('term.loading')}</div> : log.map((c, i) => {
          const at = Date.parse(c.date);
          return (
            <Line key={c.hash} sel={i === lc} onPick={pick('log', i)} onOpen={() => setView({ v: 'commit', commit: c })}>
              <span className="term-warn shrink-0">{c.hash.slice(0, 7)}</span>
              <span className="min-w-0 flex-1 truncate">
                {c.refs.length > 0 && <span className="term-accent">({c.refs.join(', ')}) </span>}{c.subject}
              </span>
              <span className="term-dim w-24 shrink-0 truncate">{c.author}</span>
              <span className="term-dim w-8 shrink-0 text-right">{Number.isFinite(at) ? ago(at) : ''}</span>
            </Line>
          );
        })}
        {hasMore && <div className="term-dim">{t('term.tools.git.more')}</div>}
      </>
    );
  } else if (view.v === 'commit' || view.v === 'cdiff') {
    const c = view.commit;
    content = (
      <>
        <div className="truncate"><span className="term-warn">{c.hash.slice(0, 7)}</span> {c.subject}</div>
        <div className="term-dim truncate">{c.author} · {c.date}</div>
        {view.v === 'commit' ? (
          files === null ? <div className="term-dim">{t('term.loading')}</div>
            : files.error ? <div className="term-err whitespace-pre-wrap">{files.error}</div>
            : fileList.length === 0 ? <div className="term-dim">{t('term.tools.git.noFiles')}</div>
            : fileList.map((f, i) => (
              <Line key={f.path} sel={i === fc} onPick={pick('commit', i)} onOpen={() => setView({ v: 'cdiff', commit: c, path: f.path })}>
                <span className={`shrink-0 w-[1ch] ${f.status === 'A' ? 'term-ok' : f.status === 'D' ? 'term-err' : 'term-warn'}`}>{f.status.slice(0, 1)}</span>
                <span className="min-w-0 truncate">{f.oldPath && <span className="term-dim">{f.oldPath} → </span>}{f.path}</span>
              </Line>
            ))
        ) : (
          <>
            <Rule>{view.path}</Rule>
            {cdiff === null ? <div className="term-dim">{t('term.loading')}</div> : <DiffText text={cdiff} />}
          </>
        )}
      </>
    );
  } else {
    content = branches === null ? <div className="term-dim">{t('term.loading')}</div> : (
      <>
        {branchRows.map((b, i) => (
          <Line key={(b.remote ? 'r:' : 'l:') + b.name} sel={i === bc} onPick={pick('branches', i)} onOpen={() => { if (!b.current) checkout(b.name); }}>
            <span className={`shrink-0 w-[1ch] ${b.current ? 'term-ok' : ''}`}>{b.current ? '*' : ' '}</span>
            <span className={`min-w-0 truncate ${b.current ? 'term-ok' : b.remote ? 'term-err' : ''}`}>{b.remote ? `remotes/${b.name}` : b.name}</span>
            {b.upstream && <span className="term-dim shrink-0 truncate">[{b.upstream}]</span>}
          </Line>
        ))}
        {branchRows.length === 0 && <div className="term-dim">{t('term.tools.git.noBranches')}</div>}
      </>
    );
  }

  return (
    <>
      <Head paneId={pane.id} actions={ask ? entryActions : actions}>
        {busy || suggesting ? <span className="whitespace-nowrap"><Spin /> <span className="term-warn">{busy ? `git ${busy}` : t('git.suggesting')}</span></span> : null}
      </Head>
      <div ref={box} className="flex-1 min-h-0 overflow-y-auto px-2 py-1">
        {content}
        {ask === 'commit' && (
          <Entry label={t('term.tools.git.commitLabel')} value={msg} onChange={setMsg} placeholder={t('term.tools.git.commitPlaceholder')}
            onSubmit={(v, push) => commit(v, push)} onCancel={() => { setAsk(null); focusCmd(pane.id); }}
            onKey={(e) => { if (e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'g') { suggest(); return true; } return false; }} />
        )}
        {ask === 'branch' && (
          <Entry label={t('term.tools.git.branchLabel')} value={branchName} onChange={setBranchName} placeholder={t('git.newBranchPrompt')}
            onSubmit={(v) => { if (v.trim()) checkout(v.trim(), true); }} onCancel={() => { setAsk(null); focusCmd(pane.id); }} />
        )}
      </div>
      {cmd({ mode: 'cmd', onSubmit: () => {}, onKey })}
    </>
  );
}

// ================================================================ run

const SHOW_LINES = 1500;

/** Ask the composer on screen to insert text; false when no chat session is open to take it. */
function sendToChat(text: string): boolean {
  const detail = { text, handled: false };
  window.dispatchEvent(new CustomEvent('vibe:insert-composer', { detail }));
  return detail.handled;
}

/** Live output of one run (SSE), resuming after the last line seen when the stream reconnects (as RunPanel). */
function useRunLog(id: string | null) {
  const [lines, setLines] = useState<LogLine[]>([]);
  const [info, setInfo] = useState<RunInfo | null>(null);
  useEffect(() => {
    setLines([]); setInfo(null);
    if (!id) return;
    let last = -1;
    let es: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let done = false;
    // Reconnects by hand so the server resumes after the last line instead of replaying the whole backlog.
    const open = () => {
      es = new EventSource(api.runStreamUrl(id, last));
      es.addEventListener('lines', (e) => {
        const batch = JSON.parse((e as MessageEvent).data) as LogLine[];
        const fresh = batch.filter((l) => l.n > last);
        if (!fresh.length) return;
        last = fresh[fresh.length - 1].n;
        setLines((prev) => { const next = prev.concat(fresh); return next.length > 3000 ? next.slice(-3000) : next; });
      });
      es.addEventListener('info', (e) => setInfo(JSON.parse((e as MessageEvent).data) as RunInfo));
      es.addEventListener('removed', () => { done = true; es?.close(); });
      es.onerror = () => { es?.close(); if (!done) retry = setTimeout(open, 2000); };
    };
    open();
    return () => { done = true; clearTimeout(retry); es?.close(); };
  }, [id]);
  return { lines, info };
}

function RunState({ run }: { run: RunInfo }) {
  if (run.status === 'running') return <span className="term-warn shrink-0 w-[8ch]"><Spin /> {t('term.tools.run.running')}</span>;
  return <span className={`shrink-0 w-[8ch] ${run.exitCode === 0 ? 'term-ok' : 'term-err'}`}>{t('term.tools.run.exit', { code: run.exitCode ?? '?' })}</span>;
}

type RunRow = { kind: 'run'; run: RunInfo } | { kind: 'script'; script: RunScript };

/** The project's scripts and processes; Enter on a process follows its output. */
export function TextRunBody({ pane, env, cmd }: BodyProps) {
  useLang();
  const cwd = pane.target.project ?? null;
  const note = (text: string, tone: 'info' | 'error' = 'info') => env.note(pane.id, text, tone);
  const [scripts, setScripts] = useState<RunScript[] | null>(null);
  const [runs, setRuns] = useState<RunInfo[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [cur, setCur] = useState(0);
  const [custom, setCustom] = useState<string | null>(null);
  /** Errors at or before this line were dismissed. */
  const [dismissed, setDismissed] = useState<Record<string, number>>({});
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const seen = useRef(new Set<string>());

  const refresh = useCallback(() => {
    if (!cwd) { setRuns([]); return; }
    const c = cwd;
    api.runList(c).then((r) => { if (pane.target.project === c) setRuns(r); }).catch(() => {});
  }, [cwd]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setScripts(null); setOpen(null); setCur(0); seen.current.clear(); refresh();
    if (cwd) api.runScripts(cwd).then((r) => setScripts(r.scripts)).catch(() => setScripts([]));
  }, [cwd, refresh]);
  useEffect(() => (cwd ? pollWhileActive(refresh, 2500) : undefined), [cwd, refresh]);
  // The followed process was removed (elsewhere, or replaced by a restart): back to the list.
  useEffect(() => {
    for (const r of runs) seen.current.add(r.id);
    if (open && seen.current.has(open) && !runs.some((r) => r.id === open)) setOpen(null);
  }, [runs, open]);

  const { lines, info: liveInfo } = useRunLog(open);
  const info = (liveInfo?.id === open ? liveInfo : null) ?? runs.find((r) => r.id === open) ?? null;
  const errors = useMemo(() => findErrors(lines, open ? dismissed[open] ?? -1 : -1), [lines, dismissed, open]);
  useEffect(() => { const el = box.current; if (open && el && stick.current) el.scrollTop = el.scrollHeight; }, [lines, open]);

  const rows: RunRow[] = [...runs.map((run) => ({ kind: 'run' as const, run })), ...(scripts ?? []).map((script) => ({ kind: 'script' as const, script }))];
  const c = Math.min(cur, Math.max(0, rows.length - 1));
  const row = rows[c];
  const runningOf = (name: string) => runs.find((r) => r.name === name && r.status === 'running');

  const follow = (id: string) => { stick.current = true; setOpen(id); };
  const start = async (name: string, command: string) => {
    if (!cwd) return;
    try { const r = await api.runStart(cwd, name, command); follow(r.id); refresh(); }
    catch (e) { note((e as Error).message, 'error'); }
  };
  const stop = (r: RunInfo | null | undefined) => { if (r?.status === 'running') api.runStop(r.id).then(refresh).catch((e: Error) => note(e.message, 'error')); };
  const remove = (r: RunInfo | null | undefined) => {
    if (!r) return;
    if (r.status === 'running') { note(t('term.tools.run.stopFirst'), 'error'); return; }
    api.runRemove(r.id).then(() => { if (open === r.id) setOpen(null); refresh(); }).catch((e: Error) => note(e.message, 'error'));
  };
  const sendErrors = () => {
    const last = errors[errors.length - 1];
    if (!last || !info) return;
    const text = fencedTerminalText(last.lines.map((l) => l.text).join('\n'), t('run.errorPrompt', { name: info.name, command: info.command }));
    note(sendToChat(text) ? t('run.sent') : t('run.noComposer'), 'info');
  };
  const openUrl = (url: string | null | undefined, inApp: boolean) => {
    if (!url) { note(t('term.tools.run.noUrl'), 'error'); return; }
    if (inApp && window.vibe?.openBrowser) void window.vibe.openBrowser(url);
    else window.open(url, '_blank');
  };
  const openRow = (r: RunRow | undefined) => {
    if (!r) return;
    if (r.kind === 'run') { follow(r.run.id); return; }
    const live = runningOf(r.script.name);
    if (live) follow(live.id); else void start(r.script.name, r.script.command);
  };

  const dismissErrors = () => { if (open) { const last = lines[lines.length - 1]?.n ?? -1; setDismissed((d) => ({ ...d, [open]: last })); } };
  const actions: Action[] = [];
  {
    const sel = open ? info : row?.kind === 'run' ? row.run : row ? runningOf(row.script.name) : undefined;
    if (!open && row) {
      const live = row.kind === 'run' || !!runningOf(row.script.name);
      actions.push(enter(live ? t('term.tools.run.act.output') : t('term.tools.run.act.start'), () => openRow(row)));
    }
    if (open) actions.push(esc(t('term.tools.act.back'), () => setOpen(null)));
    if (sel?.status === 'running') actions.push(ctrl('x', t('term.tools.run.act.stop'), () => stop(sel)));
    const proc = open ? info : row?.kind === 'run' ? row.run : null;
    const again: { name: string; command: string } | null = proc ?? (row?.kind === 'script' ? row.script : null);
    if (again) actions.push(ctrl('r', t('term.tools.run.act.restart'), () => void start(again.name, again.command)));
    if (proc?.status === 'exited') actions.push(del(t('term.tools.run.act.remove'), () => remove(proc)));
    if (open && errors.length) {
      actions.push(ctrl('e', t('run.sendErrors'), sendErrors));
      actions.push(ctrl('q', t('run.dismiss'), dismissErrors));
    }
    if (sel?.url) {
      actions.push(ctrl('o', t('term.tools.run.act.open'), () => openUrl(sel.url, false)));
      if (window.vibe?.openBrowser) actions.push(ctrl('b', t('term.tools.run.act.browser'), () => openUrl(sel.url, true)));
    }
    actions.push(ctrl('a', t('term.tools.run.act.custom'), () => setCustom('')));
  }

  const onKey = (e: KeyEv, value: string): boolean => {
    if (value || !cwd || e.nativeEvent.isComposing) return false;
    if (open) {
      if (e.key === 'End' && plain(e)) stick.current = true;
      if (scrollKey(e, box.current)) return true;
    } else {
      const m = moveKey(e, c, rows.length);
      if (m !== null) { setCur(m); return true; }
    }
    return runAction(actions, e);
  };

  if (!cwd) return (<><div className="flex-1 px-2 py-1 term-dim">{t('run.noProject')}</div>{cmd({ mode: 'cmd', onSubmit: () => {} })}</>);

  const customEntry = custom !== null && (
    <Entry label="$" value={custom} onChange={setCustom} placeholder={t('run.customPlaceholder')}
      onSubmit={(v) => { const line = v.trim(); if (!line) return; setCustom(null); focusCmd(pane.id); void start(line, line); }}
      onCancel={() => { setCustom(null); focusCmd(pane.id); }} />
  );

  if (open) {
    const shown = lines.length > SHOW_LINES ? lines.slice(-SHOW_LINES) : lines;
    const errorStarts = new Set(errors.map((b) => b.start));
    return (
      <>
        <Head paneId={pane.id} actions={actions} />
        <div key={open} ref={box} className="flex-1 min-h-0 overflow-y-auto px-2 py-1"
          onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 30; }}>
          {info && (
            <div className="flex gap-2 whitespace-nowrap">
              <RunState run={info} />
              <span className="term-accent shrink-0">{info.name}</span>
              <span className="term-dim min-w-0 flex-1 truncate">{info.command}</span>
              {info.url && <Act onClick={() => openUrl(info.url, false)} title={t('run.openExternal')}>{info.url.replace(/^https?:\/\//, '')}</Act>}
              <span className="term-dim shrink-0">{dur((info.endedAt ?? Date.now()) - info.startedAt)}</span>
            </div>
          )}
          {errors.length > 0 && (
            <div className="flex gap-2 whitespace-nowrap">
              <span className="term-err shrink-0">{t('run.errors', { n: errors.length })}:</span>
              <span className="min-w-0 flex-1 truncate">{errors[errors.length - 1].lines[0].text.trim()}</span>
            </div>
          )}
          <Rule />
          {lines.length > SHOW_LINES && <div className="term-dim">… {lines.length - SHOW_LINES} {t('run.earlier')}</div>}
          {shown.map((l) => (
            <div key={l.n} className={`whitespace-pre-wrap break-all ${errorStarts.has(l.n) ? 'term-err' : l.err ? 'term-warn' : ''}`}>{l.text || ' '}</div>
          ))}
          {!lines.length && <div className="term-dim">{info?.status === 'exited' ? t('run.noOutput') : t('run.waiting')}</div>}
          {customEntry}
        </div>
        {cmd({ mode: 'cmd', onSubmit: () => {}, onKey })}
      </>
    );
  }

  return (
    <>
      <Head paneId={pane.id} actions={actions} />
      <div className="flex-1 min-h-0 overflow-y-auto px-2 py-1">
        {runs.length > 0 && <Rule>{t('term.tools.run.procs')}</Rule>}
        {rows.map((r, i) => {
          const header = r.kind === 'script' && (i === 0 || rows[i - 1].kind === 'run') ? <Rule>{t('term.tools.run.scripts')}</Rule> : null;
          const line = r.kind === 'run' ? (
            <Line sel={i === c} onPick={() => { setCur(i); focusCmd(pane.id); }} onOpen={() => openRow(r)}>
              <RunState run={r.run} />
              <span className="term-accent w-[14ch] shrink-0 truncate">{r.run.name}</span>
              <span className="term-dim min-w-0 flex-1 truncate">{r.run.command}</span>
              {r.run.url && <span className="term-accent shrink-0">{r.run.url.replace(/^https?:\/\//, '')}</span>}
              <span className="term-dim shrink-0">{dur((r.run.endedAt ?? Date.now()) - r.run.startedAt)}</span>
            </Line>
          ) : (
            <Line sel={i === c} onPick={() => { setCur(i); focusCmd(pane.id); }} onOpen={() => openRow(r)}>
              <span className={`w-[14ch] shrink-0 truncate ${runningOf(r.script.name) ? 'term-ok' : ''}`}>{r.script.name}</span>
              <span className="term-dim min-w-0 truncate">{r.script.command}</span>
            </Line>
          );
          return <div key={r.kind === 'run' ? r.run.id : `s:${r.script.name}`}>{header}{line}</div>;
        })}
        {scripts === null && <div className="term-dim">{t('term.loading')}</div>}
        {scripts?.length === 0 && <><Rule>{t('term.tools.run.scripts')}</Rule><div className="term-dim">{t('run.noScripts')}</div></>}
        {customEntry}
      </div>
      {cmd({ mode: 'cmd', onSubmit: () => {}, onKey })}
    </>
  );
}

// ================================================================ backlog

const MODES: { id: PermissionModeId; key: string }[] = [
  { id: 'default', key: 'chat.mode.default' }, { id: 'acceptEdits', key: 'chat.mode.acceptEdits' },
  { id: 'bypassPermissions', key: 'chat.mode.bypass' }, { id: 'auto', key: 'chat.mode.auto' },
];
const MARK: Record<BacklogItem['status'], 'todo' | 'now' | 'done' | 'failed' | 'skipped'> = {
  todo: 'todo', running: 'now', done: 'done', failed: 'failed', stopped: 'skipped',
};

/** The project's task queue: prompts run one by one in fresh sessions while the queue is on. */
export function TextBacklogBody({ pane, env, cmd }: BodyProps) {
  useLang();
  const project = pane.target.project ?? '';
  const backlog = env.B.backlogs[project] ?? EMPTY_BACKLOG;
  const change = (fn: (b: Backlog) => Backlog) => env.B.update(project, fn);
  const note = (text: string, tone: 'info' | 'error' = 'info') => env.note(pane.id, text, tone);
  const items = backlog.items;
  const [cur, setCur] = useState(0);
  const c = Math.min(cur, Math.max(0, items.length - 1));
  const it = items[c];
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const addRef = useRef<HTMLInputElement>(null);
  const todo = items.filter((i) => i.status === 'todo').length;
  const modes = MODES.filter((m) => m.id !== 'auto' || backlog.agent === 'claude');

  const add = (text: string) => {
    const v = text.trim();
    if (!v) return;
    change((b) => ({ ...b, items: [...b.items, { id: crypto.randomUUID(), text: v, status: 'todo', createdAt: Date.now() }] }));
    setDraft('');
  };
  const patch = (id: string, p: Partial<BacklogItem>) => change((b) => ({ ...b, items: b.items.map((x) => (x.id === id ? { ...x, ...p } : x)) }));
  const move = (dir: -1 | 1) => {
    if (!it) return;
    if (it.status !== 'todo') { note(t('term.tools.backlog.todoOnly'), 'error'); return; }
    const j = c + dir;
    if (j < 0 || j >= items.length) return;
    change((b) => {
      const next = b.items.slice();
      const i = next.findIndex((x) => x.id === it.id);
      const k = i + dir;
      if (i < 0 || k < 0 || k >= next.length) return b;
      [next[i], next[k]] = [next[k], next[i]];
      return { ...b, items: next };
    });
    setCur(j);
  };
  const remove = () => {
    if (!it) return;
    if (it.status === 'running') { note(t('term.tools.backlog.running'), 'error'); return; }
    change((b) => ({ ...b, items: b.items.filter((x) => x.id !== it.id) }));
  };
  const edit = () => {
    if (!it) return;
    if (it.status !== 'todo') { note(t('term.tools.backlog.todoOnly'), 'error'); return; }
    setEditing({ id: it.id, text: it.text });
  };
  const openItem = () => {
    if (!it) return;
    const id = it.sessionId;
    if (id) env.replace(pane.id, { kind: 'session', target: { project, sessionId: env.S.replaced[id] ?? id } });
    else edit();
  };
  const toggleQueue = () => {
    if (!todo && !backlog.auto) { note(t('term.tools.backlog.nothingQueued'), 'error'); return; }
    change((b) => ({ ...b, auto: !b.auto }));
  };
  const toggleAgent = () => change((b) => {
    const agent = b.agent === 'claude' ? 'codex' : 'claude';
    return { ...b, agent, mode: agent === 'codex' && b.mode === 'auto' ? 'acceptEdits' : b.mode };
  });
  const cycleMode = () => change((b) => {
    const i = modes.findIndex((m) => m.id === b.mode);
    return { ...b, mode: modes[(i + 1) % modes.length].id };
  });
  const clearDone = () => change((b) => ({ ...b, items: b.items.filter((x) => x.status === 'todo' || x.status === 'running') }));

  const toggleWorktree = () => change((b) => ({ ...b, worktree: !b.worktree }));
  const moveAct = (dir: -1 | 1): Action => ({
    key: dir < 0 ? '⌥↑' : '⌥↓', label: t('term.tools.backlog.act.move'), run: () => move(dir),
    hit: (e) => (e.altKey || e.shiftKey) && !e.metaKey && !e.ctrlKey && e.key === (dir < 0 ? 'ArrowUp' : 'ArrowDown'),
  });
  const actions: Action[] = [];
  if (it?.sessionId) actions.push(enter(t('term.tools.backlog.act.open'), openItem));
  else if (it?.status === 'todo') actions.push(enter(t('term.tools.backlog.act.edit'), openItem));
  actions.push(ctrl('a', t('term.tools.backlog.act.add'), () => addRef.current?.focus()));
  if (it?.status === 'todo') actions.push(fkey(2, t('term.tools.backlog.act.edit'), edit), ctrl('e', t('term.tools.backlog.act.edit'), edit), moveAct(-1), moveAct(1));
  if (it && it.status !== 'running') actions.push(del(t('term.tools.backlog.act.remove'), remove));
  if (it && (it.status === 'failed' || it.status === 'stopped')) actions.push(ctrl('r', t('backlog.retry'), () => patch(it.id, { status: 'todo', sessionId: undefined })));
  if (items.some((x) => x.status !== 'todo' && x.status !== 'running')) actions.push(ctrl('x', t('backlog.clearDone'), clearDone));
  /** Queue settings: shown on their own line, as ⌃Q queue: on and so on. */
  const settings: Action[] = [
    ctrl('q', t('term.tools.backlog.queue', { state: backlog.auto ? t('term.tools.on') : t('term.tools.off') }), toggleQueue),
    ctrl('g', backlog.agent, toggleAgent),
    ctrl('o', (() => { const k = MODES.find((m) => m.id === backlog.mode)?.key; return k ? t(k) : backlog.mode; })(), cycleMode),
    ctrl('t', t('term.tools.backlog.worktree', { state: backlog.worktree ? t('term.tools.on') : t('term.tools.off') }), toggleWorktree),
  ];

  const onKey = (e: KeyEv, value: string): boolean => {
    if (value || !project || e.nativeEvent.isComposing) return false;
    if (runAction([moveAct(-1), moveAct(1)], e)) return true;
    const m = moveKey(e, c, items.length);
    if (m !== null) { setCur(m); return true; }
    return runAction([...actions, ...settings], e);
  };

  if (!project) return (<><div className="flex-1 px-2 py-1 term-dim">{t('git.openProject')}</div>{cmd({ mode: 'cmd', onSubmit: () => {} })}</>);

  return (
    <>
      <Head paneId={pane.id} actions={actions} />
      <div className="flex-1 min-h-0 overflow-y-auto px-2 py-1">
        <div className="flex flex-wrap gap-x-2">
          {settings.map((a, i) => (
            <Act key={a.key} className={`whitespace-nowrap ${i === 0 && backlog.auto ? 'term-warn' : ''}`} onClick={() => { focusCmd(pane.id); a.run(); }}>
              <Kbd>{keyLabel(a.key)}</Kbd> {a.label}
            </Act>
          ))}
          <span className="term-dim whitespace-nowrap">{t('backlog.count', { n: todo })}</span>
        </div>
        {backlog.mode === 'default' && todo > 0 && <div className="term-warn">{t('backlog.approvalWarn')}</div>}
        <Rule />
        {items.map((x, i) => (
          editing?.id === x.id ? (
            <Entry key={x.id} label="[ ]" value={editing.text} onChange={(v) => setEditing({ id: x.id, text: v })}
              onSubmit={(v) => { if (v.trim()) patch(x.id, { text: v.trim() }); setEditing(null); focusCmd(pane.id); }}
              onCancel={() => { setEditing(null); focusCmd(pane.id); }} />
          ) : (
            <Line key={x.id} wrap sel={i === c} onPick={() => { setCur(i); focusCmd(pane.id); }} onOpen={() => { setCur(i); if (x.sessionId) env.replace(pane.id, { kind: 'session', target: { project, sessionId: env.S.replaced[x.sessionId] ?? x.sessionId } }); else if (x.status === 'todo') setEditing({ id: x.id, text: x.text }); }}>
              <Mark state={MARK[x.status]} />
              <span className={`min-w-0 flex-1 whitespace-pre-wrap break-words ${x.status === 'done' || x.status === 'stopped' ? 'term-dim' : ''}`}
                title={t(`backlog.status.${x.status}`)}>{x.text.length > 220 ? `${x.text.slice(0, 220)}…` : x.text}</span>
              {x.startedAt && <span className="term-dim shrink-0">{dur((x.endedAt ?? Date.now()) - x.startedAt)}</span>}
            </Line>
          )
        ))}
        {!items.length && <div className="term-dim">{t('backlog.empty')}</div>}
        <Entry label="+" value={draft} onChange={setDraft} inputRef={addRef} autoFocus={false} placeholder={t('term.tools.backlog.add')}
          onSubmit={(v) => add(v)} onCancel={() => focusCmd(pane.id)} />
      </div>
      {cmd({ mode: 'cmd', onSubmit: () => {}, onKey })}
    </>
  );
}
