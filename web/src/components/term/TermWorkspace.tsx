import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, type Entry, type Favorite } from '../../lib/api';
import { displayTitle, isWorking, pendingRequests, type ChatItem } from '../../lib/chatStore';
import { t, useLang } from '../../lib/i18n';
import { setOnScreenSession } from '../../lib/useSessions';
import type { useBacklogs } from '../../lib/backlog';
import { agentDefaults } from '../../lib/agentDefaults';
import { closeTerminal, openTerminal, terminalSelection, terminalTail } from '../../lib/terminals';
import { fencedTerminalText } from '../../lib/textSearch';
import { useUsage } from '../../lib/usageStore';
import { remoteBridge, startSession as startRemote, useRemoteState, watchSession, type RemoteProjects } from '../../lib/remote';
import { parseCommand, type AgentPick, type Command } from '../../lib/term/command';
import { pushHistory, type CompleteContext } from '../../lib/term/complete';
import {
  addPane, BUILTIN_PRESETS, closePane, promotePane, emptyLayout, focusNth, layoutFromPreset, neighbor, presetFromLayout, replacePane, resizePane,
  layoutRects, sanitizeLayout, setMode, swapPanes, toggleColumns, toggleZoom, type Dir, type Pane, type Preset, type TermLayout,
} from '../../lib/term/layout';
import { sessionRows, type SessionRow } from '../../lib/term/rows';
import { baseName, parentDir } from '../../lib/paths';
import { hasView } from '../../platform';
import { keyLabel } from '../../platform/strings';
import { toast } from '../Toast';
import {
  CmdLine, disposePane, ownsShell, HelpBody, LsBody, paneLabel, PresetsBody, progress, PromptBody, PsBody,
  SchedBody, SearchBody, SessionBody, SessionsBody, ShellBody, statusMark, type BodyProps, type Sessions, type TermEnv,
} from './TermPanes';
import { TextFilesBody } from './TermFiles';
import { TextBacklogBody, TextGitBody, TextRunBody } from './TermTools';
import { GameBody } from './TermGame';
import { GAME_NAMES } from '../../lib/term/games';

export const THEMES = ['default', 'green', 'amber', 'mono'];

interface TermStateView { layout: TermLayout; presets: Preset[]; history: string[]; theme: string; fontSize: number }

/** What the app asks of the workspace: its keys (while it is on screen) and "show this session" (notification clicks). */
export interface TermHandle {
  key: (e: KeyboardEvent, k: string) => boolean;
  focusSession: (id: string) => void;
}

interface Props {
  S: Sessions;
  favorites: Favorite[];
  B: ReturnType<typeof useBacklogs>;
  /** Filled with the workspace's handle while it is mounted. */
  handle: React.MutableRefObject<TermHandle | null>;
  /** The VIBE view is on screen (the workspace stays mounted behind other tabs). */
  active: boolean;
}

const BODIES: Record<Pane['kind'], (p: BodyProps) => ReactNode> = {
  prompt: PromptBody, help: HelpBody, sessions: SessionsBody, session: SessionBody, tm: ShellBody, fm: TextFilesBody, git: TextGitBody,
  run: TextRunBody, bl: TextBacklogBody, ps: PsBody, ls: LsBody, presets: PresetsBody, search: SearchBody, sched: SchedBody, game: GameBody,
};

/** Panes that keep the keyboard in their own content (a shell, the file list) instead of the command line. */
const OWN_FOCUS = new Set<Pane['kind']>(['tm', 'fm']);

/**
 * VIBE terminal mode: text-only windows in a spiral (⌘T adds one), each with a command line that opens a project's
 * sessions (as their plan), a shell, files, Git and more by the favorite's alias. See lib/term/command.ts.
 */
export default function TermWorkspace({ S, favorites, B, handle, active }: Props) {
  useLang();
  const [state, setState] = useState<TermStateView | null>(null);
  const [notes, setNotes] = useState<Record<string, { text: string; tone: 'info' | 'error' }>>({});
  const [ticks, setTicks] = useState<Record<string, number>>({});
  /** Window being dragged by its title line (dropped on another one: they swap places). */
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropOn, setDropOn] = useState<string | null>(null);
  const [attention, setAttention] = useState<Record<string, 'done'>>({});
  /** Files picked in a file pane ("Attach"), waiting for "> n". */
  const picked = useRef<Record<string, Entry[]>>({});
  const rowsOpen = useRef<Record<string, (n: number) => void>>({});
  const remote = useRemoteState();
  const { usage } = useUsage();

  useEffect(() => {
    api.termState().then((s) => {
      let layout = sanitizeLayout(s.layout);
      if (!layout.panes.length) layout = addPane(emptyLayout(), { kind: 'prompt', target: {} })!;
      setState({ ...s, layout });
    }).catch(() => setState({ layout: addPane(emptyLayout(), { kind: 'prompt', target: {} })!, presets: [], history: [], theme: 'default', fontSize: 13 }));
  }, []);
  const stateRef = useRef(state);
  stateRef.current = state;
  const layout = state?.layout ?? emptyLayout();

  // The layout is saved a moment after it settles (and the server keeps it for the next launch).
  const savedLayout = useRef('');
  useEffect(() => {
    if (!state) return;
    const json = JSON.stringify(state.layout);
    if (json === savedLayout.current) return;
    const timer = window.setTimeout(() => { savedLayout.current = json; void api.termPatch({ layout: state.layout }).catch(() => {}); }, 400);
    return () => window.clearTimeout(timer);
  }, [state?.layout]); // eslint-disable-line react-hooks/exhaustive-deps
  // A change still waiting for that moment is written right away when the page goes (quit, reload) or the view unmounts.
  useEffect(() => {
    const flush = () => {
      const l = stateRef.current?.layout;
      if (!l) return;
      const json = JSON.stringify(l);
      if (json === savedLayout.current) return;
      savedLayout.current = json;
      void api.termPatch({ layout: l }, { keepalive: true }).catch(() => {});
    };
    window.addEventListener('pagehide', flush);
    return () => { window.removeEventListener('pagehide', flush); flush(); };
  }, []);

  /** Closed windows stay a moment where they were, shrinking away (.term-out). */
  const [leaving, setLeaving] = useState<{ pane: Pane; rect: { x: number; y: number; w: number; h: number }; n: number }[]>([]);
  const setLayout = useCallback((fn: (l: TermLayout) => TermLayout) => {
    setState((s) => {
      if (!s) return s;
      let next = fn(s.layout);
      if (!next.panes.length) next = addPane(emptyLayout(), { kind: 'prompt', target: {} })!;
      const gone = s.layout.panes.flatMap((p, i) => (next.panes.some((x) => x.id === p.id) ? [] : [{ pane: p, rect: s.layout.zoom === p.id ? { x: 0, y: 0, w: 1, h: 1 } : layoutRects(s.layout)[i], n: i + 1 }]));
      if (gone.length) {
        queueMicrotask(() => setLeaving((l) => [...l.filter((x) => !gone.some((g) => g.pane.id === x.pane.id)), ...gone]));
        window.setTimeout(() => setLeaving((l) => l.filter((x) => !gone.some((g) => g.pane.id === x.pane.id))), 200);
      }
      // Panes that went away, or turned into another kind, close the shell they owned.
      for (const p of s.layout.panes) {
        const now = next.panes.find((x) => x.id === p.id);
        if (!now || (now.kind !== p.kind && ownsShell(p))) disposePane(p);
      }
      return next === s.layout ? s : { ...s, layout: next };
    });
  }, []);
  const patchState = (patch: Partial<TermStateView>) => {
    setState((s) => (s ? { ...s, ...patch } : s));
    void api.termPatch(patch).catch(() => {});
  };

  // A session revived after a server restart has a new id; the panes follow it.
  useEffect(() => {
    if (!Object.keys(S.replaced).length) return;
    setLayout((l) => (l.panes.some((p) => p.target.sessionId && S.replaced[p.target.sessionId])
      ? { ...l, panes: l.panes.map((p) => (p.target.sessionId && S.replaced[p.target.sessionId] ? { ...p, target: { ...p.target, sessionId: S.replaced[p.target.sessionId] } } : p)) }
      : l));
  }, [S.replaced, setLayout]);

  const focusId = layout.focus;
  const focusPane = layout.panes.find((p) => p.id === focusId) ?? null;
  // Notifications skip the session on screen: here, the focused pane's.
  useEffect(() => {
    if (!active) return;
    setOnScreenSession(focusPane?.kind === 'session' && !focusPane.target.host ? focusPane.target.sessionId ?? null : null);
  }, [active, focusPane?.kind, focusPane?.target.sessionId, focusPane?.target.host]);

  // Turns that end in a pane you are not looking at mark it (green frame) until it gets focus.
  const lastWorking = useRef<Record<string, boolean>>({});
  useEffect(() => {
    const done: string[] = [];
    for (const p of layout.panes) {
      if (p.kind !== 'session' || p.target.host || !p.target.sessionId) continue;
      const s = S.sessions[p.target.sessionId];
      if (!s) continue;
      const working = isWorking(s);
      if (lastWorking.current[s.id] && !working && p.id !== focusId) done.push(p.id);
      lastWorking.current[s.id] = working;
    }
    if (done.length) setAttention((a) => ({ ...a, ...Object.fromEntries(done.map((id) => [id, 'done' as const])) }));
  }, [S.sessions, layout.panes, focusId]);
  useEffect(() => { if (focusId && attention[focusId]) setAttention((a) => { const n = { ...a }; delete n[focusId]; return n; }); }, [focusId, attention]);

  const bump = (id: string) => setTicks((x) => ({ ...x, [id]: (x[id] ?? 0) + 1 }));
  // Coming on screen (and the first load): the focused window's command line takes the keyboard.
  const loaded = !!state;
  useEffect(() => {
    if (!active || !loaded || !focusId) return;
    const p = stateRef.current?.layout.panes.find((x) => x.id === focusId);
    if (p && !OWN_FOCUS.has(p.kind)) bump(focusId);
  }, [active, loaded]); // eslint-disable-line react-hooks/exhaustive-deps
  const focus = useCallback((id: string, keyboard = false) => {
    setLayout((l) => (l.focus === id ? l : { ...l, focus: id, zoom: l.zoom && l.zoom !== id ? id : l.zoom }));
    const p = stateRef.current?.layout.panes.find((x) => x.id === id);
    if (keyboard && p && !OWN_FOCUS.has(p.kind)) bump(id);
  }, [setLayout]);
  const note = useCallback((id: string, text: string, tone: 'info' | 'error' = 'info') => setNotes((n) => ({ ...n, [id]: { text, tone } })), []);
  const replace = useCallback((id: string, next: Partial<Omit<Pane, 'id'>>) => {
    setLayout((l) => replacePane(l, id, next));
    if (next.kind) { setNotes((n) => { const c = { ...n }; delete c[id]; return c; }); if (!OWN_FOCUS.has(next.kind)) bump(id); }
  }, [setLayout]);

  const aliasOf = (path: string | undefined) => (path ? favorites.find((f) => f.path === path)?.alias : undefined);
  const projectName = useCallback((path: string | undefined) => (path ? aliasOf(path) ?? baseName(path) ?? path : '~'), [favorites]); // eslint-disable-line react-hooks/exhaustive-deps
  const projectTitle = useCallback((path: string | undefined) => (path ? favorites.find((f) => f.path === path)?.name || baseName(path) || path : '~'), [favorites]);

  // ---- sessions ----

  const defaultAgent = (): AgentPick => { try { return localStorage.getItem('vibe.agent') === 'codex' ? 'codex' : 'claude'; } catch { return 'claude'; } };

  const openRow = useCallback((paneId: string, project: string, row: SessionRow, host?: string) => {
    void (async () => {
      try {
        if (host) {
          let id = row.live;
          if (id) await watchSession({ id, agent: row.agent, cwd: project });
          else id = await startRemote({ agent: row.agent, cwd: project, permissionMode: agentDefaults(row.agent).mode, resume: row.resume });
          replace(paneId, { kind: 'session', target: { host, project, sessionId: id } });
          return;
        }
        const id = row.live ?? await S.start(project, { agent: row.agent, resume: row.resume, title: row.title });
        replace(paneId, { kind: 'session', target: { project, sessionId: id } });
      } catch (e) { note(paneId, (e as Error).message, 'error'); }
    })();
  }, [S, replace, note]);

  /** The project's rows as the sessions pane lists them (for "fr 2" / "fr last" without opening the list). */
  const projectRows = async (project: string, host?: string): Promise<SessionRow[]> => {
    if (host) {
      const b = remoteBridge()!;
      const [past, live] = await Promise.all([
        b.call<{ agent: 'claude' | 'codex'; sessionId: string; title: string; lastModified: number }[]>('history', { cwd: project }).catch(() => []),
        b.call<{ id: string; agent: 'claude' | 'codex'; cwd: string; title: string; lastActivity: number; running: boolean }[]>('sessions').catch(() => []),
      ]);
      return sessionRows(live.filter((s) => s.cwd === project).map((s) => ({ ...s, status: s.running ? 'running' : 'idle' })),
        past.map((p) => ({ agent: p.agent, sessionId: p.sessionId, summary: p.title, lastModified: p.lastModified })), (s) => s.title ?? '');
    }
    const past = await api.history(project, 'all', 60).catch(() => []);
    const live = Object.values(S.sessions).filter((s) => s.cwd === project || s.worktree?.origin === project);
    return sessionRows(live, past, (s) => displayTitle(s as never, 80) ?? t('common.new'));
  };

  const startNew = async (paneId: string, project: string, a: { agent?: AgentPick; worktree?: boolean; text?: string }, host?: string) => {
    const agent = a.agent ?? defaultAgent();
    if (host) {
      if (a.worktree) throw new Error(t('term.err.remoteTools'));
      const id = await startRemote({ agent, cwd: project, permissionMode: agentDefaults(agent).mode, model: agentDefaults(agent).model ?? undefined });
      if (a.text) await remoteBridge()?.call('send', { sessionId: id, text: a.text });
      replace(paneId, { kind: 'session', target: { host, project, sessionId: id } });
      return;
    }
    let id: string;
    if (a.worktree) {
      const wt = await api.worktreeCreate(project);
      id = await S.start(wt.path, { agent, worktree: { ...wt, origin: project } });
    } else id = await S.start(project, { agent });
    if (a.text) S.send(id, a.text, []);
    replace(paneId, { kind: 'session', target: { project, sessionId: id } });
  };

  // ---- "> n": hand what this pane shows to another pane's session ----

  const payloadOf = async (p: Pane): Promise<{ text: string; files: Entry[] } | null> => {
    switch (p.kind) {
      case 'tm': {
        const id = Number(p.arg);
        const sel = terminalSelection(id);
        const text = sel || terminalTail(id);
        return text.trim() ? { text: fencedTerminalText(text, t(sel ? 'terminal.sentSelectionLabel' : 'terminal.sentTailLabel', { cwd: p.target.project ?? '~' })), files: [] } : null;
      }
      case 'fm': {
        const files = picked.current[p.id] ?? [];
        return files.length ? { text: '', files } : null;
      }
      case 'git': {
        const cwd = p.target.project;
        if (!cwd) return null;
        const st = await api.gitStatus(cwd);
        if (!st.files.length) return null;
        let diff = '';
        for (const f of st.files.slice(0, 15)) {
          diff += f.untracked ? `?? ${f.path}\n` : await api.gitDiff(cwd, f.path, f.staged).catch(() => '');
          if (diff.length > 60000) { diff = diff.slice(0, 60000) + '\n…'; break; }
        }
        return { text: t('term.send.gitLabel', { branch: st.branch ?? '?' }) + '\n\n' + fencedTerminalText(diff), files: [] };
      }
      case 'session': {
        const s = p.target.sessionId ? S.sessions[p.target.sessionId] : undefined;
        const last = s ? [...s.items].reverse().find((it): it is Extract<ChatItem, { kind: 'assistant' }> => it.kind === 'assistant' && !!it.text) : undefined;
        return last ? { text: t('term.send.replyLabel', { name: displayTitle(s!, 40) ?? '' }) + '\n\n' + last.text.split('\n').map((l) => `> ${l}`).join('\n'), files: [] } : null;
      }
      default: return null;
    }
  };

  // ---- commands ----

  const run = useCallback((paneId: string, line: string) => {
    const cur = stateRef.current;
    if (!cur) return;
    const trimmed = line.trim();
    if (!trimmed) return;
    setState((s) => (s ? { ...s, history: pushHistory(s.history, trimmed) } : s));
    void api.termPatch({ historyAdd: trimmed }).catch(() => {});
    setNotes((n) => { const c = { ...n }; delete c[paneId]; return c; });
    // "2" in a list pane opens its 2nd row.
    if (/^\d+$/.test(trimmed) && rowsOpen.current[paneId]) { rowsOpen.current[paneId](Number(trimmed)); return; }
    // Through the ref: `run` is created once, the command must see the latest favorites, presets and remote state.
    void execRef.current(paneId, parseCommand(trimmed)).catch((e: Error) => note(paneId, e.message, 'error'));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const exec = async (paneId: string, c: Command) => {
    const cur = stateRef.current!;
    const pane = cur.layout.panes.find((p) => p.id === paneId);
    switch (c.kind) {
      case 'none': return;
      case 'error': note(paneId, t(`term.err.${c.code}`, { word: c.detail ?? '' }), 'error'); return;
      case 'help': case 'ls': case 'ps': case 'presets': replace(paneId, { kind: c.kind, target: {} }); return;
      case 'main': setLayout((l) => promotePane(l, paneId)); return;
      case 'zoom': setLayout((l) => toggleZoom(l, paneId)); return;
      case 'game':
        if (!(GAME_NAMES as readonly string[]).includes(c.name)) throw new Error(t('term.err.noGame', { name: c.name, list: GAME_NAMES.join(', ') }));
        replace(paneId, { kind: 'game', target: {}, arg: c.name });
        return;
      case 'layout': {
        if (cur.layout.panes.length < 3 && c.mode !== 'spiral') throw new Error(t('term.err.layoutFew'));
        setLayout((l) => (c.mode === 'toggle' ? toggleColumns(l) ?? l : setMode(l, c.mode)));
        return;
      }
      case 'sched': if (!hasView('schedule')) throw new Error(t('term.sched.unavailable')); replace(paneId, { kind: 'sched', target: {} }); return;
      case 'search': replace(paneId, { kind: 'search', target: {}, arg: c.query }); return;
      case 'save': {
        const preset = presetFromLayout(c.name, cur.layout);
        patchState({ presets: [...cur.presets.filter((p) => p.name !== c.name), preset] });
        note(paneId, t('term.saved', { name: c.name, n: preset.panes.length }));
        return;
      }
      case 'load': {
        const p = cur.presets.find((x) => x.name === c.name) ?? BUILTIN_PRESETS.find((x) => x.name === c.name);
        if (!p) throw new Error(t('term.err.noPreset', { name: c.name }));
        if (!p.panes.some((x) => x.project)) throw new Error(t('term.err.presetNeedsProject', { name: c.name }));
        setLayout(() => layoutFromPreset(p));
        return;
      }
      case 'all': {
        const ids = [...new Set(cur.layout.panes.filter((p) => p.kind === 'session' && !p.target.host && p.target.sessionId && S.sessions[p.target.sessionId]).map((p) => p.target.sessionId!))];
        for (const id of ids) S.send(id, c.text, []);
        note(paneId, t('term.all.sent', { n: ids.length }));
        return;
      }
      case 'theme':
        if (!THEMES.includes(c.name)) throw new Error(t('term.err.theme', { list: THEMES.join(', ') }));
        patchState({ theme: c.name });
        return;
      case 'font': {
        const size = c.size === '+' ? cur.fontSize + 1 : c.size === '-' ? cur.fontSize - 1 : c.size;
        patchState({ fontSize: Math.min(28, Math.max(9, size)) });
        return;
      }
      case 'send': {
        if (!pane) return;
        const target = cur.layout.panes[c.pane - 1];
        const sid = target?.kind === 'session' && !target.target.host ? target.target.sessionId : undefined;
        if (!sid || !S.sessions[sid]) throw new Error(t('term.err.sendTarget', { n: c.pane }));
        const payload = await payloadOf(pane);
        if (!payload) throw new Error(t('term.err.sendNothing'));
        S.send(sid, payload.text, payload.files.map((f) => ({ path: f.path, name: f.name, kind: /\.(png|jpe?g|gif|webp|avif|bmp|svg|heic)$/i.test(f.name) ? 'image' as const : 'file' as const })));
        note(paneId, t('term.send.done', { n: c.pane }));
        return;
      }
      case 'project': {
        let project: string;
        const host = c.host;
        if (host) {
          const name = (remote.hostName ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
          if (remote.status !== 'connected' || !(host === 'r' || host === 'remote' || (name && name.startsWith(host)))) throw new Error(t('term.err.remoteNotConnected', { host }));
          const projects = await remoteBridge()!.call<RemoteProjects>('projects');
          const f = projects.favorites.find((x) => x.alias === c.alias);
          if (!f) throw new Error(t('term.err.noRemoteAlias', { alias: c.alias, host: remote.hostName ?? host }));
          project = f.path;
        } else {
          const f = favorites.find((x) => x.alias === c.alias);
          if (!f) throw new Error(t('term.err.noAlias', { alias: c.alias }));
          project = f.path;
        }
        const a = c.action;
        switch (a.type) {
          case 'list': replace(paneId, { kind: 'sessions', target: { project, ...(host ? { host } : {}) } }); return;
          case 'open': case 'last': {
            const rows = await projectRows(project, host);
            const row = rows[a.type === 'last' ? 0 : a.index - 1];
            if (!row) throw new Error(t('term.err.noRow', { n: a.type === 'last' ? 1 : a.index }));
            openRow(paneId, project, row, host);
            return;
          }
          case 'new': await startNew(paneId, project, a, host); return;
          case 'tool':
            if (host) throw new Error(t('term.err.remoteTools'));
            replace(paneId, { kind: a.tool, target: { project } });
            return;
          case 'preset': {
            const p = cur.presets.find((x) => x.name === a.name) ?? BUILTIN_PRESETS.find((x) => x.name === a.name);
            if (!p) throw new Error(t('term.err.noPreset', { name: a.name }));
            if (host) throw new Error(t('term.err.remoteTools'));
            setLayout(() => layoutFromPreset(p, project));
            return;
          }
        }
      }
    }
  };

  const execRef = useRef(exec);
  execRef.current = exec;

  // ---- keys (the app hands over ⌘ shortcuts while VIBE is on screen in terminal mode) ----

  const keyRef = useRef<TermHandle['key']>(() => false);
  keyRef.current = (e, k) => {
    const cur = stateRef.current;
    if (!cur) return false;
    const l = cur.layout;
    const id = l.focus;
    const arrow: Record<string, Dir> = { arrowleft: 'left', arrowright: 'right', arrowup: 'up', arrowdown: 'down' };
    // ⌘T: a new window (⇧⌘T is the app's terminal mode toggle).
    if (k === 't' && !e.shiftKey && !e.altKey) {
      const next = addPane(l, { kind: 'prompt', target: {} });
      if (!next) { toast(t('term.full'), 'error'); return true; }
      setLayout(() => next);
      bump(next.focus!);
      return true;
    }
    if (k === 'w' && !e.shiftKey && id) { setLayout((x) => closePane(x, id)); return true; }
    if (k === 'k' && !e.shiftKey && id) {
      window.dispatchEvent(new CustomEvent('term:cmd', { detail: id }));
      bump(id);
      return true;
    }
    // ⌘J: the focused session's own shell (open, move into it, fold it away).
    if (k === 'j' && !e.shiftKey && !e.altKey && id && l.panes.find((p) => p.id === id)?.kind === 'session') {
      window.dispatchEvent(new CustomEvent('term:shell', { detail: id }));
      return true;
    }
    // ⌘\: three columns (from 3 windows) and back to the spiral.
    if (k === '\\' && !e.shiftKey && !e.altKey) {
      const next = toggleColumns(l);
      if (!next) toast(t('term.err.layoutFew'), 'error'); else setLayout(() => next);
      return true;
    }
    if (k === 'enter' && id) { setLayout((x) => (e.shiftKey ? promotePane(x, id) : toggleZoom(x, id))); return true; }
    // ⇧⌘ arrows move the focus to the window that way, ⌥⌘ arrows swap this window with it.
    if (arrow[k] && id && e.shiftKey !== e.altKey) {
      const other = neighbor(l, id, arrow[k]);
      if (other) { if (e.altKey) setLayout((x) => swapPanes(x, id, other)); else focus(other, true); }
      return true;
    }
    if (/^[1-9]$/.test(k) && !e.shiftKey && !e.altKey) {
      const target = l.panes[Number(k) - 1];
      if (target) { setLayout((x) => focusNth(x, Number(k))); if (!OWN_FOCUS.has(target.kind)) bump(target.id); }
      return true;
    }
    if ((k === '[' || k === ']') && id) { setLayout((x) => resizePane(x, id, k === ']' ? 0.05 : -0.05)); return true; }
    if ((k === '=' || k === '-') && e.altKey) { patchState({ fontSize: Math.min(28, Math.max(9, cur.fontSize + (k === '=' ? 1 : -1))) }); return true; }
    return false;
  };
  useEffect(() => {
    handle.current = {
      key: (e, k) => keyRef.current(e, k),
      focusSession: (sid) => {
        const cur = stateRef.current;
        if (!cur) return;
        const shown = cur.layout.panes.find((p) => p.kind === 'session' && !p.target.host && p.target.sessionId === sid);
        if (shown) { focus(shown.id, true); return; }
        const s = S.sessions[sid];
        if (cur.layout.focus && s) replace(cur.layout.focus, { kind: 'session', target: { project: s.worktree?.origin ?? s.cwd, sessionId: sid } });
      },
    };
    return () => { handle.current = null; };
  });

  // ---- render ----

  const aliases = useMemo(() => favorites.flatMap((f) => (f.alias ? [f.alias] : [])), [favorites]);
  const [remoteAliases, setRemoteAliases] = useState<string[]>([]);
  useEffect(() => {
    if (remote.status !== 'connected') { setRemoteAliases([]); return; }
    void remoteBridge()?.call<RemoteProjects>('projects').then((p) => setRemoteAliases(p.favorites.flatMap((f) => (f.alias ? [f.alias] : [])))).catch(() => {});
  }, [remote.status, remote.hostId]);
  const hostWord = (remote.hostName ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const ctx: CompleteContext = {
    aliases, presets: [...new Set([...(state?.presets ?? []).map((p) => p.name), ...BUILTIN_PRESETS.map((p) => p.name)])], themes: THEMES,
    hosts: remote.status === 'connected' && hostWord ? [hostWord] : [], remoteAliases,
  };

  const env: TermEnv = {
    S, favorites, B, presets: state?.presets ?? [], fontSize: state?.fontSize ?? 13, projectName, projectTitle, replace, note, openRow, run,
    focus: (id) => focus(id),
    setRows: (id, open) => { if (open) rowsOpen.current[id] = open; else delete rowsOpen.current[id]; },
  };
  // A built-in Claude command the SDK cannot show (/plugin, /hooks, ...): the chat view opens it in the right panel's
  // terminal, which is off screen here, so it gets a shell window of its own (capture: runs before App's listener).
  useEffect(() => {
    if (!active) return;
    const h = (e: Event) => {
      const d = (e as CustomEvent<{ cwd: string; cmd: string; title: string; handled: boolean }>).detail;
      const cur = stateRef.current;
      if (!cur || d.handled) return;
      const tab = openTerminal(d.cwd, d.cmd, d.title, { pane: true, fontSize: cur.fontSize });
      const next = addPane(cur.layout, { kind: 'tm', target: { project: d.cwd }, arg: String(tab.id) });
      if (!next) { closeTerminal(tab.id); toast(t('term.full'), 'error'); d.handled = true; e.stopImmediatePropagation(); return; }
      setLayout(() => next);
      d.handled = true;
      e.stopImmediatePropagation();
    };
    window.addEventListener('vibe:run-in-terminal', h, { capture: true });
    return () => window.removeEventListener('vibe:run-in-terminal', h, { capture: true });
  }, [active, setLayout]);

  // "Open this file" (a plan's created files, attachments): the chat view shows it in the right panel, which is off
  // screen here, so it opens in a file window of its own (capture: before App's listener).
  useEffect(() => {
    if (!active) return;
    const h = (e: Event) => {
      const path = (e as CustomEvent<{ path?: string }>).detail?.path;
      const cur = stateRef.current;
      if (!path || !cur) return;
      e.stopImmediatePropagation();
      const next = addPane(cur.layout, { kind: 'fm', target: { project: parentDir(path) || path }, arg: path });
      if (next) setLayout(() => next);
      else if (cur.layout.focus) replace(cur.layout.focus, { kind: 'fm', target: { project: parentDir(path) || path }, arg: path });
    };
    window.addEventListener('vibe:open-file', h, { capture: true });
    return () => window.removeEventListener('vibe:open-file', h, { capture: true });
  }, [active, setLayout, replace]);

  // File panes report what "Attach" picked; "> n" sends it.
  useEffect(() => {
    const h = (e: Event) => {
      const d = (e as CustomEvent<{ paneId: string; entries: Entry[] }>).detail;
      picked.current[d.paneId] = d.entries;
      note(d.paneId, t('term.fm.picked', { n: d.entries.length }));
    };
    window.addEventListener('term:pick', h);
    return () => window.removeEventListener('term:pick', h);
  }, [note]);

  if (!state) return <div className="term-root flex-1" />;
  const rects = layoutRects(layout);
  const zoom = layout.zoom;

  return (
    <div className="term-root flex-1 min-w-0 flex flex-col px-1 pb-1" data-theme={state.theme} style={{ ['--term-font' as string]: `${state.fontSize}px` }}>
      <div className="flex-1 min-h-0 relative">
        {layout.panes.map((p, i) => {
          const r = zoom ? (zoom === p.id ? { x: 0, y: 0, w: 1, h: 1 } : rects[i]) : rects[i];
          const hidden = !!zoom && zoom !== p.id;
          const s = p.kind === 'session' && !p.target.host && p.target.sessionId ? S.sessions[p.target.sessionId] : undefined;
          const waiting = s ? pendingRequests(s) > 0 : false;
          const Body = BODIES[p.kind] ?? PromptBody;
          const cmd: BodyProps['cmd'] = (c) => (
            <CmdLine paneId={p.id} history={state.history} ctx={ctx} focusTick={ticks[p.id] ?? 0} note={notes[p.id] ?? null}
              mode={c.mode} inline={c.inline} placeholder={c.placeholder} onKey={c.onKey} onEscape={c.onEscape}
              onSubmit={(text) => { c.onSubmit(text); if (c.mode === 'cmd') run(p.id, text); }} />
          );
          return (
            <section key={p.id} className={`term-pane term-in absolute flex flex-col overflow-hidden ${hidden ? 'term-hidden' : ''} ${zoom === p.id ? 'z-10' : ''}`} data-focused={p.id === focusId}
              data-attention={waiting ? 'waiting' : attention[p.id] ?? undefined} data-drop={dropOn === p.id || undefined} aria-hidden={hidden || undefined}
              style={rectStyle(r)}
              onMouseDown={() => { if (p.id !== focusId) focus(p.id); }}
              onDragOver={(e) => { if (dragging && dragging !== p.id) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (dropOn !== p.id) setDropOn(p.id); } }}
              onDragLeave={(e) => { if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setDropOn((d) => (d === p.id ? null : d)); }}
              onDrop={(e) => { e.preventDefault(); if (dragging && dragging !== p.id) setLayout((l) => swapPanes(l, dragging, p.id)); setDragging(null); setDropOn(null); }}>
              <header className="shrink-0 h-8 flex items-center gap-2 px-2.5 border-b border-[var(--term-border)] whitespace-nowrap cursor-grab select-none" draggable
                title={t('term.pane.dragHint')}
                onDragStart={(e) => { e.dataTransfer.setData('text/plain', p.id); e.dataTransfer.effectAllowed = 'move'; setDragging(p.id); }}
                onDragEnd={() => { setDragging(null); setDropOn(null); }}
                onDoubleClick={() => setLayout((l) => toggleZoom(l, p.id))}>
                <span className={p.id === focusId ? 'term-accent' : 'term-dim'}>[{i + 1}]</span>
                <span className="min-w-0 flex-1 truncate">{paneLabel(p, env)}</span>
                {s && <span className={statusMark(s).cls}>{statusMark(s).mark} {progress(s)}</span>}
                <span className="flex items-center gap-1.5 term-dim">
                  {p.kind === 'session' && !p.target.host && (
                    <button type="button" className="p-0 hover:text-[var(--term-accent)]" title={t('term.pane.shell', { key: keyLabel('⌘J') })}
                      onClick={(e) => { e.stopPropagation(); focus(p.id); window.dispatchEvent(new CustomEvent('term:shell', { detail: p.id })); }}>[sh]</button>
                  )}
                  <button type="button" className="p-0 hover:text-[var(--term-accent)] disabled:opacity-30" title={t('term.pane.main')} disabled={i === 0}
                    onClick={(e) => { e.stopPropagation(); setLayout((l) => promotePane(l, p.id)); }}>[main]</button>
                  <button type="button" className="p-0 hover:text-[var(--term-accent)]" title={t(zoom === p.id ? 'term.pane.unzoom' : 'term.pane.zoom')}
                    onClick={(e) => { e.stopPropagation(); setLayout((l) => toggleZoom(l, p.id)); }}>{zoom === p.id ? '[unzoom]' : '[zoom]'}</button>
                  <button type="button" className="p-0 hover:text-[var(--term-err)]" title={t('term.pane.close')}
                    onClick={(e) => { e.stopPropagation(); setLayout((l) => closePane(l, p.id)); }}>[x]</button>
                </span>
              </header>
              <Body pane={p} env={env} focused={active && p.id === focusId} focusTick={ticks[p.id] ?? 0} cmd={cmd} />
            </section>
          );
        })}
        {leaving.map((x) => (
          <section key={`gone-${x.pane.id}`} className="term-pane term-out absolute flex flex-col overflow-hidden pointer-events-none" style={rectStyle(x.rect)} aria-hidden>
            <header className="shrink-0 h-8 flex items-center px-2.5 border-b border-[var(--term-border)] term-dim whitespace-nowrap">[{x.n}] {paneLabel(x.pane, env)}</header>
          </section>
        ))}
      </div>
      <StatusLine layout={layout} env={env} usage={usage} remote={remote.status === 'connected' ? remote.hostName : null} />
    </div>
  );
}

/** A pane rectangle (fractions of the area) as CSS, with a 2px gutter all round. */
function rectStyle(r: { x: number; y: number; w: number; h: number }): React.CSSProperties {
  return { left: `calc(${r.x * 100}% + 2px)`, top: `calc(${r.y * 100}% + 2px)`, width: `calc(${r.w * 100}% - 4px)`, height: `calc(${r.h * 100}% - 4px)` };
}

function StatusLine({ layout, env, usage, remote }: { layout: TermLayout; env: TermEnv; usage: ReturnType<typeof useUsage>['usage']; remote: string | null }) {
  const left = (w: { usedPct: number } | null | undefined) => (w ? `${Math.max(0, Math.round(100 - w.usedPct))}%` : '—');
  return (
    <div className="shrink-0 h-5 px-1 flex items-center gap-3 whitespace-nowrap overflow-hidden term-dim">
      {layout.panes.map((p, i) => {
        const s = p.kind === 'session' && !p.target.host && p.target.sessionId ? env.S.sessions[p.target.sessionId] : undefined;
        const st = s ? statusMark(s) : null;
        return (
          <span key={p.id} className={p.id === layout.focus ? 'term-accent' : ''}>
            {i + 1}:{p.target.host ? `${p.target.host}:` : ''}{p.target.project ? env.projectName(p.target.project) : p.kind}
            {st && <span className={st.cls}> {st.mark}{progress(s!) ? ` ${progress(s!)}` : ''}</span>}
          </span>
        );
      })}
      <span className="flex-1" />
      {remote && <span className="term-ok">⇄ {remote}</span>}
      <span>claude {left(usage?.claude?.fiveHour)}</span>
      <span>codex {left(usage?.codex?.fiveHour)}</span>
    </div>
  );
}
