import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import '@xterm/xterm/css/xterm.css';
import { api, type Entry, type Favorite, type Listing, type ScheduleSnapshot, type HistoryHit } from '../../lib/api';
import { displayTitle, isWorking, pendingRequests, type ChatItem, type ChatSession } from '../../lib/chatStore';
import { buildPlan, type PlanTurn } from '../../lib/planView';
import { t, useLang } from '../../lib/i18n';
import { sessionActivity } from '../../lib/activity';
import { closeTerminal, ensureStarted, fitTerminal, openTerminal, setTerminalFontSize, useTerminals, writeTerminal, type TerminalTab } from '../../lib/terminals';
import { remoteBridge, useRemoteChat, watchSession } from '../../lib/remote';
import { complete, type CompleteContext } from '../../lib/term/complete';
import type { Attachment, PermissionModeId } from '../../lib/agent';
import { routeSlash, withAppCommands, EFFORT_LEVELS, type SlashRoute } from '../../lib/slashCommands';
import Composer from '../Composer';
import { ModelChoiceDialog, runInTerminal } from '../ChatPanel';
import { ChoiceDialog, McpManagerDialog } from '../SlashDialogs';
import { toast } from '../Toast';
import { BUILTIN_PRESETS, type Pane, type Preset } from '../../lib/term/layout';
import { ago, fit, sessionRows, type SessionRow } from '../../lib/term/rows';
import { hasView } from '../../platform';
import type { useSessions } from '../../lib/useSessions';
import type { useBacklogs } from '../../lib/backlog';
import { EMPTY_BACKLOG } from '../../lib/backlog';
import PlanView from '../PlanView';
import { SubagentProvider, type SubagentControls } from '../Subagents';
import FileList from '../FileList';
import Preview from '../Preview';
import GitPanel from '../GitPanel';
import RunPanel from '../RunPanel';
import BacklogPanel from '../BacklogPanel';
import { termHelpGroups } from './TermHelp';

export type Sessions = ReturnType<typeof useSessions>;

/** What every pane body gets from the workspace. */
export interface TermEnv {
  S: Sessions;
  favorites: Favorite[];
  B: ReturnType<typeof useBacklogs>;
  presets: Preset[];
  fontSize: number;
  /** Alias, else folder name. */
  projectName: (path: string | undefined) => string;
  replace: (paneId: string, next: Partial<Omit<Pane, 'id'>>) => void;
  note: (paneId: string, text: string, tone?: 'info' | 'error') => void;
  /** Open a listed session in the pane (resuming a past one). */
  openRow: (paneId: string, project: string, row: SessionRow, host?: string) => void;
  /** Run a command line typed in a pane. */
  run: (paneId: string, line: string) => void;
  /** Focus this pane (clicks inside it). */
  focus: (paneId: string) => void;
  /** Rows a list pane shows, so the command line can open "2" + Enter. */
  setRows: (paneId: string, open: ((n: number) => void) | null) => void;
}

// ---- plan progress (cached per items array: the status line asks for every session on each render) ----

const planCache = new WeakMap<ChatItem[], PlanTurn | null>();
export function lastTurn(items: ChatItem[]): PlanTurn | null {
  let v = planCache.get(items);
  if (v === undefined) { const turns = buildPlan(items); v = turns[turns.length - 1] ?? null; planCache.set(items, v); }
  return v;
}
/** "3/5" of the latest request's plan, or '' without one. */
export function progress(s: ChatSession): string {
  const turn = lastTurn(s.items);
  const steps = (turn as (PlanTurn & { steps?: { status: string }[] }) | null)?.steps ?? [];
  return steps.length ? `${steps.filter((x) => x.status === 'completed').length}/${steps.length}` : '';
}

export function statusMark(s: ChatSession): { mark: string; cls: string; label: string } {
  if (pendingRequests(s)) return { mark: '⏸', cls: 'term-warn', label: t('term.status.waiting') };
  if (isWorking(s)) return { mark: '●', cls: 'term-warn', label: t('term.status.running') };
  if (s.status === 'closed') return { mark: '○', cls: 'term-dim', label: t('term.status.closed') };
  return { mark: '●', cls: 'term-ok', label: t('term.status.idle') };
}

// ---- command line ----

interface CmdLineProps {
  paneId: string;
  mode: 'cmd' | 'msg';
  history: string[];
  ctx: CompleteContext;
  /** Bumped by the workspace to move keyboard focus here (⌘K, pane focus). */
  focusTick: number;
  placeholder?: string;
  /** Flows under the content (a session's plan) instead of sitting on the pane's bottom edge. */
  inline?: boolean;
  onSubmit: (text: string) => void;
  /** Keys the pane body handles first (approvals, list moves); true when used. */
  onKey?: (e: React.KeyboardEvent<HTMLInputElement>, value: string) => boolean;
  onEscape?: () => void;
  note?: { text: string; tone: 'info' | 'error' } | null;
}

/** The pane's bottom line: `❯` for commands, `›` for messages to the session. ↑↓ history, Tab completion. */
export function CmdLine({ paneId, mode, history, ctx, focusTick, placeholder, inline, onSubmit, onKey, onEscape, note }: CmdLineProps) {
  const [value, setValue] = useState('');
  const [cands, setCands] = useState<string[]>([]);
  const hist = useRef<number | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (focusTick) input.current?.focus(); }, [focusTick]);
  const key = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (onKey?.(e, value)) { e.preventDefault(); return; }
    if (e.key === 'Enter') {
      e.preventDefault();
      const v = value;
      setValue(''); setCands([]); hist.current = null;
      onSubmit(v);
      return;
    }
    if (e.key === 'Escape') { if (value) { setValue(''); setCands([]); } else onEscape?.(); e.preventDefault(); return; }
    if (e.key === 'Tab' && mode === 'cmd') {
      e.preventDefault();
      const c = complete(value, ctx);
      setValue(c.value); setCands(c.candidates);
      return;
    }
    const up = e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p');
    const down = e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n');
    if ((up || down) && mode === 'cmd' && history.length) {
      e.preventDefault();
      const i = hist.current === null ? (up ? history.length - 1 : null) : hist.current + (up ? -1 : 1);
      if (i === null || i >= history.length) { hist.current = null; setValue(''); return; }
      hist.current = Math.max(0, i);
      setValue(history[hist.current]);
    }
  };
  return (
    <div className={inline ? 'px-1 pb-2' : 'shrink-0 border-t border-[var(--term-border)] px-2 py-1'} data-term-cmd={paneId}>
      {cands.length > 0 && <div className="term-dim truncate">{cands.join('  ')}</div>}
      {note && <div className={`${note.tone === 'error' ? 'term-err' : 'term-dim'} whitespace-pre-wrap break-words`}>{note.text}</div>}
      <div className="flex items-center gap-2">
        <span className={mode === 'cmd' ? 'term-accent' : 'term-ok'}>{mode === 'cmd' ? '❯' : '›'}</span>
        <input ref={input} value={value} spellCheck={false} autoCapitalize="off" autoCorrect="off" placeholder={placeholder}
          onChange={(e) => { setValue(e.target.value); if (cands.length) setCands([]); }} onKeyDown={key}
          className="term-input flex-1 min-w-0" />
      </div>
    </div>
  );
}

// ---- list (sessions, ps, search, presets, ls, sched) ----

interface ListRow { key: string; cells: ReactNode; onOpen: () => void; onKey?: (k: string) => boolean }

/** Arrow-key list driven from the command line: ↑↓ move while the line is empty, Enter opens, "2⏎" opens row 2. */
function useList(rows: ListRow[], env: TermEnv, paneId: string) {
  const [sel, setSel] = useState(0);
  const cur = Math.min(sel, Math.max(0, rows.length - 1));
  const ref = useRef(rows);
  ref.current = rows;
  useEffect(() => { env.setRows(paneId, (n) => ref.current[n - 1]?.onOpen()); return () => env.setRows(paneId, null); }, [paneId]); // eslint-disable-line react-hooks/exhaustive-deps
  const onKey = (e: React.KeyboardEvent<HTMLInputElement>, value: string) => {
    if (value) return false;
    if (e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'j')) { setSel(Math.min(cur + 1, rows.length - 1)); return true; }
    if (e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'k')) { setSel(Math.max(cur - 1, 0)); return true; }
    // Vim-like jumps that do not take letters away from the command line: Home / End, page up / down.
    if (e.key === 'Home') { setSel(0); return true; }
    if (e.key === 'End') { setSel(Math.max(0, rows.length - 1)); return true; }
    if (e.key === 'PageDown' || (e.ctrlKey && e.key === 'd')) { setSel(Math.min(cur + 10, rows.length - 1)); return true; }
    if (e.key === 'PageUp' || (e.ctrlKey && e.key === 'u')) { setSel(Math.max(cur - 10, 0)); return true; }
    if (e.key === 'Enter' && rows[cur]) { rows[cur].onOpen(); return true; }
    if (e.key.length === 1 && rows[cur]?.onKey?.(e.key)) return true;
    return false;
  };
  const view = (
    <div className="flex-1 min-h-0 overflow-y-auto px-2 py-1">
      {rows.map((r, i) => (
        <div key={r.key} ref={i === cur ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
          onClick={() => setSel(i)} onDoubleClick={r.onOpen}
          className={`flex gap-2 whitespace-nowrap cursor-default ${i === cur ? 'term-sel' : ''}`}>
          <span className="term-dim w-6 shrink-0 text-right">{i + 1}</span>{r.cells}
        </div>
      ))}
    </div>
  );
  return { onKey, view, selected: rows[cur] };
}

// ---- pane bodies ----

export interface BodyProps { pane: Pane; env: TermEnv; focused: boolean; /** Bumped to move the keyboard into the pane. */ focusTick: number; cmd: (p: Omit<CmdLineProps, 'paneId' | 'history' | 'ctx' | 'focusTick' | 'note'>) => ReactNode }

export function HelpBody({ cmd }: BodyProps) {
  useLang();
  return (
    <>
      <div className="flex-1 min-h-0 overflow-y-auto px-3 py-2">
        <div className="term-accent mb-1">{t('term.help.title')}</div>
        {termHelpGroups().map((g) => (
          <div key={g.title} className="mb-2">
            <div className="term-dim">{g.title}</div>
            {g.rows.map(([a, b]) => <div key={a} className="flex gap-3"><span className="shrink-0 w-[46%] truncate">{a}</span><span className="term-dim min-w-0 truncate">{b}</span></div>)}
          </div>
        ))}
      </div>
      {cmd({ mode: 'cmd', onSubmit: () => {} })}
    </>
  );
}

export function PromptBody({ cmd }: BodyProps) {
  useLang();
  return (
    <>
      <div className="flex-1 min-h-0 px-3 py-2 term-dim">
        <div>{t('term.prompt.hello')}</div>
        <div>{t('term.prompt.hint')}</div>
      </div>
      {cmd({ mode: 'cmd', placeholder: t('term.prompt.placeholder'), onSubmit: () => {} })}
    </>
  );
}

/** A project's sessions: open ones first, then past conversations to resume. */
export function SessionsBody({ pane, env, cmd }: BodyProps) {
  useLang();
  const project = pane.target.project ?? '';
  const host = pane.target.host;
  const [past, setPast] = useState<{ agent: 'claude' | 'codex'; sessionId: string; summary: string; customTitle?: string; lastModified: number }[] | null>(null);
  const [remoteLive, setRemoteLive] = useState<{ id: string; agent: 'claude' | 'codex'; cwd: string; title: string; lastActivity: number; running: boolean; waiting: number }[]>([]);
  useEffect(() => {
    let alive = true;
    if (host) {
      const b = remoteBridge();
      if (!b) return;
      void b.call<{ agent: 'claude' | 'codex'; sessionId: string; title: string; lastModified: number }[]>('history', { cwd: project })
        .then((h) => { if (alive) setPast(h.map((x) => ({ agent: x.agent, sessionId: x.sessionId, summary: x.title, lastModified: x.lastModified }))); }).catch(() => { if (alive) setPast([]); });
      void b.call<typeof remoteLive>('sessions').then((l) => { if (alive) setRemoteLive(l.filter((s) => s.cwd === project)); }).catch(() => {});
    } else {
      api.history(project, 'all', 60).then((h) => { if (alive) setPast(h); }).catch(() => { if (alive) setPast([]); });
    }
    return () => { alive = false; };
  }, [project, host]);
  const live = host
    ? remoteLive.map((s) => ({ id: s.id, agent: s.agent, cwd: s.cwd, title: s.title, status: s.running ? 'running' : 'idle', lastActivity: s.lastActivity }))
    : Object.values(env.S.sessions).filter((s) => s.cwd === project || s.worktree?.origin === project);
  const rows = sessionRows(live, past ?? [], (s) => (host ? s.title ?? '' : displayTitle(s as ChatSession, 80) ?? t('common.new')) || t('common.new'));
  const list = useList(rows.map((r) => {
    const s = r.live && !host ? env.S.sessions[r.live] : undefined;
    const st = s ? statusMark(s) : r.live ? { mark: '●', cls: 'term-ok', label: '' } : { mark: ' ', cls: 'term-dim', label: '' };
    return {
      key: r.key,
      onOpen: () => env.openRow(pane.id, project, r, host),
      cells: (
        <>
          <span className={`${st.cls} w-3 shrink-0`}>{st.mark}</span>
          <span className="term-dim w-12 shrink-0">{r.agent === 'codex' ? 'codex' : 'claude'}</span>
          <span className="min-w-0 flex-1 truncate">{fit(r.title, 120)}</span>
          {s && progress(s) && <span className="term-accent shrink-0">{progress(s)}</span>}
          <span className="term-dim w-8 shrink-0 text-right">{r.at ? ago(r.at) : ''}</span>
        </>
      ),
    };
  }), env, pane.id);
  return (
    <>
      <div className="shrink-0 px-3 pt-1 term-dim truncate">{t('term.sessions.head', { project: env.projectName(project) })}</div>
      {past === null ? <div className="flex-1 px-3 term-dim">{t('term.loading')}</div> : rows.length ? list.view : <div className="flex-1 px-3 term-dim">{t('term.sessions.none')}</div>}
      {cmd({ mode: 'cmd', onSubmit: () => {}, onKey: list.onKey, placeholder: t('term.sessions.placeholder') })}
    </>
  );
}

/** A session shown as its plan only; the line right under the last request talks to it (and takes commands after ⌘K). */
export function SessionBody({ pane, env, cmd, focusTick }: BodyProps) {
  useLang();
  const id = pane.target.sessionId ?? null;
  const host = pane.target.host;
  const remote = useRemoteChat(host ? id : null);
  const s: ChatSession | null = host ? remote : (id ? env.S.sessions[id] ?? null : null);
  const [mode, setMode] = useState<'msg' | 'cmd'>('msg');
  /** Built-in Claude commands the SDK cannot show (/model, /mcp, /effort): handled here like the chat view does. */
  const [slash, setSlash] = useState<SlashRoute | null>(null);
  useEffect(() => setSlash(null), [id]);
  const planBox = useRef<HTMLDivElement>(null);
  // The pane's own shell under the plan (⌘J, the header's >_, or "!command" on the line), in the session's folder.
  const { tabs } = useTerminals();
  const shellId = pane.arg && Number.isFinite(Number(pane.arg)) ? Number(pane.arg) : null;
  const shellTab = shellId === null ? undefined : tabs.find((x) => x.id === shellId);
  const [shellOpen, setShellOpen] = useState(false);
  const [shellFocus, setShellFocus] = useState(0);
  const [lineFocus, setLineFocus] = useState(0);
  const [split, setSplit] = useState(0.4);
  const drawer = useRef<HTMLDivElement>(null);
  const b = host ? remoteBridge() : null;
  // A remote pane restored from the saved layout: start following its session again (the host replays it).
  useEffect(() => { if (host && id && !remote) void watchSession({ id, agent: 'claude', cwd: pane.target.project ?? '' }).catch(() => {}); }, [host, id]); // eslint-disable-line react-hooks/exhaustive-deps
  const fail = (e: Error) => toast(e.message, 'error');
  const act = {
    send: (text: string, files: Attachment[]) => {
      if (!s) return;
      if (b) { if (text) void b.call('send', { sessionId: s.id, text }).catch(fail); return; }
      env.S.send(s.id, text, files);
    },
    approve: (requestId: string, decision: 'allow' | 'allow_always' | 'deny', message?: string) => { if (!s) return; if (b) void b.call('approve', { sessionId: s.id, requestId, decision, message }); else env.S.approve(s.id, requestId, decision, message); },
    answer: (requestId: string, answers: Record<string, string>) => { if (!s) return; if (b) void b.call('answer', { sessionId: s.id, requestId, answers }); else env.S.answer(s.id, requestId, answers); },
    interrupt: () => { if (!s) return; if (b) void b.call('interrupt', { sessionId: s.id }); else env.S.interrupt(s.id); },
    mode: (m: PermissionModeId) => { if (!s) return; if (b) void b.call('mode', { sessionId: s.id, mode: m }).catch(fail); else env.S.setMode(s.id, m); },
    model: (m: string | null) => { if (!s) return; if (b) void b.call('model', { sessionId: s.id, model: m }).catch(fail); else env.S.setModel(s.id, m); },
  };
  const subagents = useMemo<SubagentControls>(() => ({
    tasks: s?.tasks, cwd: s?.cwd ?? '', agentSessionId: s?.agent === 'claude' ? s?.agentSessionId : undefined,
    stop: s && !host && s.agent === 'claude' ? (taskId: string) => env.S.stopTask(s.id, taskId) : undefined,
    background: s && !host && s.agent === 'claude' ? (toolUseId: string) => env.S.backgroundTask(s.id, toolUseId) : undefined,
  }), [s?.tasks, s?.cwd, s?.agentSessionId, s?.agent, s?.id, host]); // eslint-disable-line react-hooks/exhaustive-deps
  const toList = () => env.replace(pane.id, { kind: pane.target.project ? 'sessions' : 'prompt', target: { project: pane.target.project, host } });
  if (!s) {
    return (
      <>
        <div className="flex-1 px-3 py-2 term-dim">{t('term.session.gone')}</div>
        {cmd({ mode: 'cmd', onSubmit: () => {}, onEscape: toList })}
      </>
    );
  }
  const running = s.status === 'running' || s.status === 'compacting';
  const approval = [...s.items].reverse().find((it): it is Extract<ChatItem, { kind: 'approval' }> => it.kind === 'approval' && !it.decision);
  const question = [...s.items].reverse().find((it): it is Extract<ChatItem, { kind: 'question' }> => it.kind === 'question' && !it.resolved);
  /** Keys taken before the line's own while nothing is typed: approvals, answers, Ctrl+C, scrolling the plan, Esc. */
  const onKey = (e: React.KeyboardEvent<HTMLElement>, value: string) => {
    if (value || e.nativeEvent.isComposing) return false;
    if (e.key === 'Escape') { toList(); return true; }
    if (approval && (e.key === 'y' || e.key === 'n' || (e.key === 'a' && approval.canAlwaysAllow))) {
      act.approve(approval.id, e.key === 'y' ? 'allow' : e.key === 'a' ? 'allow_always' : 'deny');
      return true;
    }
    if (question && question.questions.length === 1 && !question.questions[0].multiSelect && /^[1-9]$/.test(e.key)) {
      const q = question.questions[0];
      const o = q.options[Number(e.key) - 1];
      if (o) { act.answer(question.id, { [q.question]: o.label }); return true; }
    }
    if (e.key === 'c' && e.ctrlKey && running) { act.interrupt(); return true; }
    // Page up / down (Ctrl+U / D), Home / End scroll the plan while the line is empty.
    const scroller = planBox.current?.querySelector<HTMLElement>('.overflow-y-auto, .overflow-auto');
    if (scroller) {
      const page = scroller.clientHeight * 0.8;
      if (e.key === 'PageDown' || (e.ctrlKey && e.key === 'd')) { scroller.scrollBy({ top: page }); return true; }
      if (e.key === 'PageUp' || (e.ctrlKey && e.key === 'u')) { scroller.scrollBy({ top: -page }); return true; }
      if (e.key === 'Home') { scroller.scrollTop = 0; return true; }
      if (e.key === 'End') { scroller.scrollTop = scroller.scrollHeight; return true; }
    }
    return false;
  };
  const hint = approval ? t('term.session.approveHint', { tool: approval.toolName, always: approval.canAlwaysAllow ? ' · a' : '' })
    : question ? t('term.session.questionHint') : running ? t('term.session.runningHint') : t('term.session.placeholder');
  const runSlash = (route: SlashRoute) => {
    if (route.kind === 'terminal') { if (runInTerminal(s.cwd, route.command)) toast(t('slash.inTerminal', { cmd: route.command })); else toast(t('slash.noTerminal'), 'error'); }
    else if (route.kind === 'model' && route.model) { act.model(route.model); toast(t('slash.modelSet', { model: route.model })); }
    else setSlash(route);
  };
  const openShell = (command?: string) => {
    if (host) { toast(t('term.shell.remote'), 'error'); return; }
    let tab = shellTab;
    if (!tab || tab.status === 'closed') {
      if (tab) closeTerminal(tab.id);
      tab = openTerminal(s.cwd, undefined, undefined, { pane: true, fontSize: env.fontSize });
      env.replace(pane.id, { arg: String(tab.id) });
    }
    setShellOpen(true);
    setShellFocus((n) => n + 1);
    if (command) writeTerminal(tab.id, command + '\r');
  };
  /** ⌘J: open the shell, move into it, or (from inside it) fold it away and go back to the line. */
  const toggleShell = () => {
    if (!shellOpen || !shellTab) { openShell(); return; }
    if (drawer.current?.contains(document.activeElement)) { setShellOpen(false); setLineFocus((n) => n + 1); return; }
    setShellFocus((n) => n + 1);
  };
  const dragSplit = (e: React.MouseEvent) => {
    e.preventDefault(); e.stopPropagation();
    const box = drawer.current?.parentElement?.getBoundingClientRect();
    if (!box) return;
    const move = (ev: MouseEvent) => setSplit(Math.min(0.85, Math.max(0.15, (box.bottom - ev.clientY) / box.height)));
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  // The same composer as the chat view (pictures with previews, files, @ mentions, / commands, drawing, forms,
  // permission mode, drafts), drawn as a plain line; ⌘K swaps it for the pane's command line.
  const footer = mode === 'cmd'
    ? cmd({ mode: 'cmd', inline: true, onSubmit: () => setMode('msg'), onEscape: () => setMode('msg') })
    : (
      <Composer key={s.id} variant="term" draftKey={s.id} cwd={s.cwd} agent={s.agent} disabled={s.status === 'closed'} running={running}
        mode={s.permissionMode} commands={s.agent === 'claude' ? withAppCommands(s.commands) : s.commands}
        focusTick={focusTick + lineFocus} placeholder={hint} onKeyFirst={onKey} noAttach={host ? t('term.session.attachRemote') : undefined}
        onSend={(text, atts) => {
          if (!atts.length && /^!\s*\S/.test(text)) { openShell(text.replace(/^!\s*/, '')); return; }
          const route = s.agent === 'claude' && !host && !atts.length ? routeSlash(text) : null;
          if (route) { runSlash(route); return; }
          act.send(text, atts);
        }}
        onStop={act.interrupt} onMode={act.mode}
        tasks={host ? undefined : s.tasks} taskRootLabel={displayTitle(s, 24) ?? (s.agent === 'codex' ? 'Codex' : 'Claude')} taskRootSub={s.agentSessionId?.slice(0, 8)}
        onStopTask={!host && s.agent === 'claude' ? (taskId) => env.S.stopTask(s.id, taskId) : undefined} />
    );
  return (
    <>
      <div ref={planBox} className="flex-1 min-h-0 overflow-hidden flex flex-col">
        <SubagentProvider value={subagents}>
          <PlanView items={s.items} cwd={s.cwd} activity={sessionActivity(s)} running={running} tasks={s.tasks} remote={!!host}
            onJump={() => {}} onApprove={act.approve} onAnswer={act.answer} footer={footer} />
        </SubagentProvider>
      </div>
      {shellOpen && shellTab && (
        <div ref={drawer} className="shrink-0 relative border-t border-[var(--term-border)]" style={{ height: `${split * 100}%` }} data-term-shell="">
          <div className="absolute -top-1 inset-x-0 h-2 z-10 cursor-row-resize" onMouseDown={dragSplit} title={t('term.shell.resize')} />
          <ShellView tab={shellTab} fontSize={env.fontSize} focus={shellFocus} className="absolute inset-0" />
          {shellTab.status !== 'open' && <div className="absolute top-1 right-3 term-dim pointer-events-none">{shellTab.status === 'closed' ? t('terminal.exited') : t('terminal.connecting')}</div>}
        </div>
      )}
      <PaneEvent paneId={pane.id} name="term:cmd" on={() => setMode('cmd')} />
      <PaneEvent paneId={pane.id} name="term:shell" on={toggleShell} />
      {slash?.kind === 'mcp' && <McpManagerDialog sessionId={s.id} onClose={() => setSlash(null)} onOpenTerminal={() => { setSlash(null); runSlash({ kind: 'terminal', command: '/mcp' }); }} />}
      {slash?.kind === 'model' && <ModelChoiceDialog value={s.model ?? null} onPick={act.model} onClose={() => setSlash(null)} />}
      {slash?.kind === 'effort' && (
        <ChoiceDialog title={t('slash.effortTitle')} choices={EFFORT_LEVELS.map((v) => ({ value: v, label: t(`slash.effort.${v}`), description: t(`slash.effortDesc.${v}`) }))}
          onPick={(v) => { setSlash(null); act.send(`/effort ${v}`, []); }} onClose={() => setSlash(null)} />
      )}
    </>
  );
}

/**
 * A window event aimed at one pane (detail = pane id) from the workspace's keys: `term:cmd` (⌘K turns a session's
 * message line into a command line), `term:shell` (⌘J opens / enters / folds its shell).
 */
function PaneEvent({ paneId, name, on }: { paneId: string; name: string; on: () => void }) {
  const ref = useRef(on);
  ref.current = on;
  useEffect(() => {
    const h = (e: Event) => { if ((e as CustomEvent<string>).detail === paneId) ref.current(); };
    window.addEventListener(name, h);
    return () => window.removeEventListener(name, h);
  }, [paneId, name]);
  return null;
}

/** Puts a shell's xterm (kept alive in lib/terminals) into this box and keeps it fitted; `focus` truthy / bumped moves the keyboard in. */
function ShellView({ tab, fontSize, focus, className }: { tab: TerminalTab | undefined; fontSize: number; focus: boolean | number; className: string }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el || !tab) return;
    el.appendChild(tab.host);
    ensureStarted(tab.id);
    fitTerminal(tab.id);
    const ro = new ResizeObserver(() => fitTerminal(tab.id));
    ro.observe(el);
    return () => { ro.disconnect(); if (tab.host.parentNode === el) el.removeChild(tab.host); };
  }, [tab?.id, tab?.host]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (tab) setTerminalFontSize(tab.id, fontSize); }, [tab?.id, fontSize]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (focus && tab) tab.host.querySelector('textarea')?.focus(); }, [focus, tab?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  return <div ref={box} className={className} />;
}

/** A shell in the project folder, owned by this pane (closed with it). */
export function ShellBody({ pane, env, focused, cmd }: BodyProps) {
  const [cmdOpen, setCmdOpen] = useState(false);
  const { tabs } = useTerminals();
  const idRef = useRef<number | null>(null);
  // One shell per pane; its id is kept on the pane (arg) so a re-render or relaunch of the view finds it again.
  useEffect(() => {
    const known = pane.arg ? Number(pane.arg) : NaN;
    if (Number.isFinite(known) && tabs.some((x) => x.id === known)) { idRef.current = known; return; }
    const tab = openTerminal(pane.target.project ?? '~', undefined, undefined, { pane: true, fontSize: env.fontSize });
    idRef.current = tab.id;
    env.replace(pane.id, { arg: String(tab.id) });
  }, [pane.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const tab = tabs.find((x) => x.id === (idRef.current ?? Number(pane.arg)));
  useEffect(() => {
    const h = (e: Event) => { if ((e as CustomEvent<string>).detail === pane.id) setCmdOpen(true); };
    window.addEventListener('term:cmd', h);
    return () => window.removeEventListener('term:cmd', h);
  }, [pane.id]);
  return (
    <>
      <ShellView tab={tab} fontSize={env.fontSize} focus={focused && !cmdOpen} className="flex-1 min-h-0 relative" />
      {tab && tab.status !== 'open' && <div className="absolute top-9 right-3 term-dim">{tab.status === 'closed' ? t('terminal.exited') : t('terminal.connecting')}</div>}
      {cmdOpen && cmd({ mode: 'cmd', onSubmit: () => setCmdOpen(false), onEscape: () => setCmdOpen(false) })}
    </>
  );
}

/** Panes that own a shell kept in `arg`: a shell window, and a session's shell under its plan. */
export function ownsShell(p: Pane): boolean { return (p.kind === 'tm' || p.kind === 'session') && !!p.arg && Number.isFinite(Number(p.arg)); }

/** Stops the pane's shell when the pane goes away for good (closed or turned into something else). */
export function disposePane(p: Pane) {
  if (ownsShell(p)) closeTerminal(Number(p.arg));
}

/** The project's files; Enter on a file previews it in place, Esc goes back. */
export const FilesBody = memo(function FilesBody({ pane, env, focused, cmd }: BodyProps) {
  const root = pane.target.project ?? '~';
  const [dir, setDir] = useState(pane.arg || root);
  const [listing, setListing] = useState<Listing | null>(null);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const [tick, setTick] = useState(0);
  const [preview, setPreview] = useState<Entry | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let alive = true;
    api.list(dir).then((l) => { if (alive) { setListing(l); setError(null); } }).catch((e: Error & { code?: string }) => { if (alive) setError({ code: e.code ?? 'ERR', message: e.message }); });
    return () => { alive = false; };
  }, [dir, tick]);
  useEffect(() => { if (dir !== pane.arg) env.replace(pane.id, { arg: dir }); }, [dir]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (focused && !preview) box.current?.querySelector<HTMLElement>('[data-own-find]')?.focus(); }, [focused, preview]);
  return (
    <>
      <div ref={box} className="flex-1 min-h-0 relative" onKeyDownCapture={(e) => { if (preview && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setPreview(null); } }}>
        <div className={`absolute inset-0 ${preview ? 'invisible' : ''}`}>
          <FileList listing={listing} error={error} isFavorite={env.favorites.some((f) => f.path === listing?.path)}
            onNavigate={(p) => setDir(p)} onPreview={(e) => setPreview(e)} onToggleFavorite={() => {}} onRefresh={() => setTick((n) => n + 1)}
            onAttach={(entries) => window.dispatchEvent(new CustomEvent('term:pick', { detail: { paneId: pane.id, entries: entries.filter((x) => !x.isDir) } }))} />
        </div>
        {preview && <div className="absolute inset-0" tabIndex={-1} ref={(el) => el?.focus()}><Preview entry={preview} /></div>}
      </div>
      {cmd({ mode: 'cmd', onSubmit: () => {}, onEscape: () => setPreview(null) })}
    </>
  );
});

export function GitBody({ pane, cmd }: BodyProps) {
  return (
    <>
      <div className="flex-1 min-h-0 relative"><div className="absolute inset-0"><GitPanel cwd={pane.target.project ?? null} visible /></div></div>
      {cmd({ mode: 'cmd', onSubmit: () => {} })}
    </>
  );
}

export function RunBody({ pane, cmd }: BodyProps) {
  return (
    <>
      <div className="flex-1 min-h-0 relative"><div className="absolute inset-0"><RunPanel cwd={pane.target.project ?? null} visible /></div></div>
      {cmd({ mode: 'cmd', onSubmit: () => {} })}
    </>
  );
}

export function BacklogBody({ pane, env, cmd }: BodyProps) {
  const project = pane.target.project ?? '';
  const backlog = env.B.backlogs[project] ?? EMPTY_BACKLOG;
  return (
    <>
      <div className="flex-1 min-h-0 overflow-y-auto p-2">
        <BacklogPanel backlog={backlog} onChange={(fn) => env.B.update(project, fn)} compact
          onFocusSession={(id) => env.replace(pane.id, { kind: 'session', target: { project, sessionId: env.S.replaced[id] ?? id } })} />
      </div>
      {cmd({ mode: 'cmd', onSubmit: () => {} })}
    </>
  );
}

/** Every open session: Enter shows it here, y / n answer its approval on the spot. */
export function PsBody({ pane, env, cmd }: BodyProps) {
  useLang();
  const all = Object.values(env.S.sessions).sort((a, b) => (pendingRequests(b) - pendingRequests(a)) || ((b.lastActivity ?? 0) - (a.lastActivity ?? 0)));
  const list = useList(all.map((s) => {
    const st = statusMark(s);
    const project = s.worktree?.origin ?? s.cwd;
    const approval = [...s.items].reverse().find((it): it is Extract<ChatItem, { kind: 'approval' }> => it.kind === 'approval' && !it.decision);
    return {
      key: s.id,
      onOpen: () => env.replace(pane.id, { kind: 'session', target: { project, sessionId: s.id } }),
      onKey: (k: string) => {
        if (!approval || (k !== 'y' && k !== 'n')) return false;
        env.S.approve(s.id, approval.id, k === 'y' ? 'allow' : 'deny');
        return true;
      },
      cells: (
        <>
          <span className={`${st.cls} w-3 shrink-0`}>{st.mark}</span>
          <span className="w-14 shrink-0 truncate term-accent">{env.projectName(project)}</span>
          <span className="term-dim w-12 shrink-0">{s.agent}</span>
          <span className="min-w-0 flex-1 truncate">{displayTitle(s, 80) ?? t('common.new')}</span>
          {approval ? <span className="term-warn shrink-0">{t('term.ps.approve', { tool: approval.toolName })}</span> : <span className="term-accent shrink-0">{progress(s)}</span>}
          <span className="term-dim w-28 shrink-0 truncate text-right">{sessionActivity(s) ?? st.label}</span>
        </>
      ),
    };
  }), env, pane.id);
  return (
    <>
      <div className="shrink-0 px-3 pt-1 term-dim">{t('term.ps.head', { n: all.length })}</div>
      {all.length ? list.view : <div className="flex-1 px-3 term-dim">{t('term.ps.none')}</div>}
      {cmd({ mode: 'cmd', onSubmit: () => {}, onKey: list.onKey })}
    </>
  );
}

export function LsBody({ pane, env, cmd }: BodyProps) {
  useLang();
  const favs = [...env.favorites].sort((a, b) => (a.alias ? 0 : 1) - (b.alias ? 0 : 1) || a.name.localeCompare(b.name));
  const list = useList(favs.map((f) => ({
    key: f.path,
    onOpen: () => env.replace(pane.id, { kind: 'sessions', target: { project: f.path } }),
    cells: (<><span className="term-accent w-10 shrink-0">{f.alias ?? '—'}</span><span className="w-40 shrink-0 truncate">{f.name}</span><span className="term-dim min-w-0 truncate">{f.path}</span></>),
  })), env, pane.id);
  return (
    <>
      <div className="shrink-0 px-3 pt-1 term-dim">{t('term.ls.head')}</div>
      {favs.length ? list.view : <div className="flex-1 px-3 term-dim">{t('term.ls.none')}</div>}
      {cmd({ mode: 'cmd', onSubmit: () => {}, onKey: list.onKey })}
    </>
  );
}

export function PresetsBody({ pane, env, cmd }: BodyProps) {
  useLang();
  const all = [...env.presets, ...BUILTIN_PRESETS.filter((b) => !env.presets.some((p) => p.name === b.name))];
  const list = useList(all.map((p) => ({
    key: p.name,
    onOpen: () => env.run(pane.id, `load ${p.name}`),
    cells: (<><span className="term-accent w-16 shrink-0">{p.name}</span><span className="term-dim min-w-0 truncate">{p.panes.map((x) => x.project ? `${x.kind}:${env.projectName(x.project)}` : x.kind).join('  ')}{BUILTIN_PRESETS.some((b) => b === p) ? `  (${t('term.presets.builtin')})` : ''}</span></>),
  })), env, pane.id);
  return (
    <>
      <div className="shrink-0 px-3 pt-1 term-dim">{t('term.presets.head')}</div>
      {list.view}
      {cmd({ mode: 'cmd', onSubmit: () => {}, onKey: list.onKey })}
    </>
  );
}

/** Past conversations matching `/words`; Enter resumes one here. */
export function SearchBody({ pane, env, cmd }: BodyProps) {
  useLang();
  const [hits, setHits] = useState<HistoryHit[] | null>(null);
  useEffect(() => {
    let alive = true;
    setHits(null);
    api.historySearch(pane.arg ?? '').then((h) => { if (alive) setHits(h); }).catch(() => { if (alive) setHits([]); });
    return () => { alive = false; };
  }, [pane.arg]);
  const list = useList((hits ?? []).map((h) => ({
    key: h.agent + h.sessionId,
    onOpen: () => { if (h.cwd) env.openRow(pane.id, h.cwd, { key: h.sessionId, agent: h.agent, title: h.title, resume: h.sessionId, at: h.lastModified }); },
    cells: (<><span className="term-accent w-14 shrink-0 truncate">{h.cwd ? env.projectName(h.cwd) : '~'}</span><span className="w-48 shrink-0 truncate">{h.title}</span><span className="term-dim min-w-0 flex-1 truncate">{h.snippet.replace(/\s+/g, ' ')}</span><span className="term-dim w-8 shrink-0 text-right">{ago(h.lastModified)}</span></>),
  })), env, pane.id);
  return (
    <>
      <div className="shrink-0 px-3 pt-1 term-dim truncate">{t('term.search.head', { q: pane.arg ?? '' })}</div>
      {hits === null ? <div className="flex-1 px-3 term-dim">{t('term.loading')}</div> : hits.length ? list.view : <div className="flex-1 px-3 term-dim">{t('term.search.none')}</div>}
      {cmd({ mode: 'cmd', onSubmit: () => {}, onKey: list.onKey })}
    </>
  );
}

/** Schedules (macOS): Enter runs one now. */
export function SchedBody({ pane, env, cmd }: BodyProps) {
  useLang();
  const [snap, setSnap] = useState<ScheduleSnapshot | null>(null);
  useEffect(() => { if (hasView('schedule')) api.schedules().then(setSnap).catch(() => setSnap(null)); }, []);
  const list = useList((snap?.schedules ?? []).map((s) => ({
    key: s.id,
    onOpen: () => { if (window.confirm(t('term.sched.confirm', { name: s.name }))) api.scheduleRunNow(s.id).then((x) => { setSnap(x); env.note(pane.id, t('term.sched.started', { name: s.name })); }).catch((e: Error) => env.note(pane.id, e.message, 'error')); },
    cells: (<><span className={`${s.enabled ? 'term-ok' : 'term-dim'} w-3 shrink-0`}>{s.enabled ? '●' : '○'}</span><span className="w-40 shrink-0 truncate">{s.name}</span><span className="term-accent w-28 shrink-0 truncate">{s.cron}</span><span className="term-dim min-w-0 truncate">{env.projectName(s.cwd)} · {s.agent}</span></>),
  })), env, pane.id);
  if (!hasView('schedule')) return (<><div className="flex-1 px-3 py-2 term-dim">{t('term.sched.unavailable')}</div>{cmd({ mode: 'cmd', onSubmit: () => {} })}</>);
  return (
    <>
      <div className="shrink-0 px-3 pt-1 term-dim">{t('term.sched.head')}</div>
      {snap === null ? <div className="flex-1 px-3 term-dim">{t('term.loading')}</div> : list.view}
      {cmd({ mode: 'cmd', onSubmit: () => {}, onKey: list.onKey })}
    </>
  );
}

/** Short label of what a pane shows, for its title line and the status line. */
export function paneLabel(p: Pane, env: Pick<TermEnv, 'projectName' | 'S'>): string {
  const proj = p.target.project ? env.projectName(p.target.project) : '';
  const host = p.target.host ? `${p.target.host}:` : '';
  switch (p.kind) {
    case 'session': {
      const s = p.target.sessionId && !p.target.host ? env.S.sessions[p.target.sessionId] : undefined;
      return `${host}${proj} ${s ? (displayTitle(s, 30) ?? t('common.new')) : t('term.kind.session')}`.trim();
    }
    case 'sessions': return `${host}${proj} ${t('term.kind.sessions')}`.trim();
    case 'prompt': return t('term.kind.prompt');
    case 'search': return `/${p.arg ?? ''}`;
    default: return `${proj} ${p.kind}`.trim();
  }
}

