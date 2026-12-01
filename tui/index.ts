/**
 * Vibrato in a plain terminal: the VIBE terminal mode's command line without Electron, for a Linux console,
 * an SSH login (forward the port: ssh -L 11398:127.0.0.1:11398 host) or any terminal next to the app.
 *
 * It talks to the running Vibrato server (127.0.0.1, VIBRATO_PORT or 11398) like the app's own page does and
 * shares its command grammar (web/src/lib/term/command.ts), aliases, history and session state.
 *
 *   npm run tui                     (or: node scripts/platform.cjs tui)
 *
 * One view at a time: a project's sessions, a session shown as its plan (messages go to it; ":q" leaves,
 * y / n answer an approval, a number answers a question, ":x" stops the turn), and the shell / Git / files of a
 * project run in this terminal. Windows, presets and the other panels stay in the app.
 */
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import WebSocket from 'ws';
import { parseCommand, type Command } from '../web/src/lib/term/command';
import { complete, pushHistory } from '../web/src/lib/term/complete';
import { ago, fit, inFolder, sessionRows, type SessionRow } from '../web/src/lib/term/rows';
import { displayTitle, itemsFromHistory, pendingRequests, reduceEvent, type ChatItem, type ChatSession } from '../web/src/lib/chatStore';
import { buildPlan } from '../web/src/lib/planView';
import type { AgentEvent, AgentId } from '../web/src/lib/agent';

const PORT = Number(process.env.VIBRATO_PORT) || 11398;
const BASE = `http://127.0.0.1:${PORT}`;
const KO = /^ko/i.test(process.env.LANG ?? Intl.DateTimeFormat().resolvedOptions().locale);
const L = (en: string, ko: string) => (KO ? ko : en);

const c = {
  dim: (s: string) => `\x1b[2m${s}\x1b[0m`, accent: (s: string) => `\x1b[36m${s}\x1b[0m`, ok: (s: string) => `\x1b[32m${s}\x1b[0m`,
  warn: (s: string) => `\x1b[33m${s}\x1b[0m`, err: (s: string) => `\x1b[31m${s}\x1b[0m`, bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
};

interface Favorite { path: string; name: string; alias?: string }
interface LiveRow { id: string; agent: AgentId; cwd: string; createdAt: number; agentSessionId?: string }
interface Past { agent: AgentId; sessionId: string; summary: string; customTitle?: string; lastModified: number }

async function get<T>(path: string): Promise<T> {
  const r = await fetch(BASE + path);
  if (!r.ok) throw new Error(`${r.status} ${await r.text().catch(() => '')}`.trim());
  return r.json() as Promise<T>;
}
async function send(path: string, method: string, body: unknown): Promise<unknown> {
  const r = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${r.status} ${await r.text().catch(() => '')}`.trim());
  return r.json();
}

// ---- agent socket: the sessions this terminal follows ----

const sessions = new Map<string, ChatSession>();
const waitingStart = new Map<string, (id: string) => void>();
let ws: WebSocket | undefined;
let closing = false;

function connect(): Promise<void> {
  return new Promise((resolve, reject) => {
    ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    ws.on('open', () => resolve());
    ws.on('error', (e) => reject(e));
    ws.on('close', () => { if (closing) return; console.log(c.err(L('\nThe Vibrato server closed the connection.', '\nVibrato 서버 연결이 끊겼습니다.'))); process.exit(1); });
    ws.on('message', (raw) => {
      let m: { type?: string; sessionId?: string; seq?: number; ts?: number; event?: AgentEvent; requestId?: string; requestCwd?: string; agent?: AgentId; message?: string };
      try { m = JSON.parse(String(raw)); } catch { return; }
      if (m.type === 'session.started' && m.requestId && m.sessionId) {
        sessions.set(m.sessionId, blank(m.sessionId, m.agent ?? 'claude', m.requestCwd ?? ''));
        waitingStart.get(m.requestId)?.(m.sessionId);
        waitingStart.delete(m.requestId);
        return;
      }
      if (m.type === 'session.startFailed') { console.log(c.err(m.message ?? 'start failed')); prompt(); return; }
      if (m.event && m.sessionId) {
        const s = sessions.get(m.sessionId);
        if (!s || (m.seq! > 0 && m.seq! <= s.lastSeq)) return;
        sessions.set(m.sessionId, reduceEvent(s, m.event, m.seq ?? 0, m.ts ?? Date.now()));
        if (m.sessionId === attached) scheduleRender();
      }
    });
  });
}
const wsSend = (msg: unknown) => ws?.send(JSON.stringify(msg));
const blank = (id: string, agent: AgentId, cwd: string): ChatSession => ({ id, agent, cwd, permissionMode: 'default', status: 'starting', items: [], totalCostUsd: 0, lastSeq: 0 });

function startSession(cwd: string, agent: AgentId, resume?: string): Promise<string> {
  const requestId = crypto.randomUUID();
  return new Promise((resolve) => {
    waitingStart.set(requestId, resolve);
    wsSend({ type: 'session.start', requestId, agent, cwd, ...(resume ? { resume } : {}) });
  });
}
function follow(id: string, agent: AgentId, cwd: string) {
  if (!sessions.has(id)) sessions.set(id, blank(id, agent, cwd));
  wsSend({ type: 'session.attach', sessionId: id, after: sessions.get(id)!.lastSeq });
}

// ---- views ----

let favorites: Favorite[] = [];
let history: string[] = [];
let attached: string | null = null;
let rows: { open: () => Promise<void> }[] = [];
const rl = readline.createInterface({
  input: process.stdin, output: process.stdout, terminal: !!process.stdin.isTTY, historySize: 200,
  completer: (line: string) => {
    const r = complete(line, { aliases: favorites.flatMap((f) => (f.alias ? [f.alias] : [])), presets: [], themes: [] });
    return [r.candidates.length ? r.candidates : [r.value.slice(line.lastIndexOf(' ') + 1)], line.slice(line.lastIndexOf(' ') + 1)];
  },
});
let inputDone = false;
function prompt() {
  if (inputDone) return;
  rl.setPrompt(attached ? c.ok('› ') : c.accent('❯ '));
  rl.prompt(true);
}
const name = (path: string) => favorites.find((f) => f.path === path)?.alias ?? path.split(/[\\/]/).filter(Boolean).pop() ?? path;

let renderTimer: NodeJS.Timeout | null = null;
function scheduleRender() {
  if (renderTimer) return;
  renderTimer = setTimeout(() => { renderTimer = null; render(); }, 120);
}

/** The attached session as its plan: request, steps, what it is doing, and what it waits for. */
function render() {
  const s = attached ? sessions.get(attached) : null;
  if (!s) return;
  const out: string[] = [];
  const cols = process.stdout.columns || 100;
  const running = s.status === 'running' || s.status === 'compacting';
  const state = pendingRequests(s) ? c.warn(L('⏸ waiting', '⏸ 승인 대기')) : running ? c.warn(L('● running', '● 실행 중')) : s.status === 'closed' ? c.dim(L('○ closed', '○ 닫힘')) : c.ok(L('● idle', '● 대기'));
  out.push(`${c.bold(name(s.cwd))} · ${s.agent} · ${fit(displayTitle(s, 60) ?? L('new', '새 세션'), cols - 40)}  ${state}`);
  out.push(c.dim('─'.repeat(Math.min(cols, 120))));
  const turns = buildPlan(s.items);
  const turn = turns[turns.length - 1] as (typeof turns)[number] & { steps?: { content: string; status: string }[] } | undefined;
  if (turn?.user) out.push(c.accent('» ') + fit(turn.user.text.split('\n')[0], cols - 4));
  for (const [i, st] of (turn?.steps ?? []).entries()) {
    const mark = st.status === 'completed' ? c.ok('✓') : st.status === 'in_progress' ? c.warn('▸') : c.dim('·');
    out.push(`  ${mark} ${i + 1}. ${fit(st.content, cols - 8)}`);
  }
  const last = [...s.items].reverse().find((it): it is Extract<ChatItem, { kind: 'assistant' }> => it.kind === 'assistant' && !!it.text);
  if (last) {
    out.push('');
    for (const line of last.text.split('\n').slice(-12)) out.push(fit(line, cols - 2));
  }
  const approval = [...s.items].reverse().find((it): it is Extract<ChatItem, { kind: 'approval' }> => it.kind === 'approval' && !it.decision);
  const question = [...s.items].reverse().find((it): it is Extract<ChatItem, { kind: 'question' }> => it.kind === 'question' && !it.resolved);
  if (approval) out.push('', c.warn(L(`Allow ${approval.toolName}? y / n${approval.canAlwaysAllow ? ' / a (always)' : ''}`, `${approval.toolName} 허용? y / n${approval.canAlwaysAllow ? ' / a (항상)' : ''}`)));
  if (question) for (const q of question.questions) { out.push('', c.warn(q.question)); q.options.forEach((o, i) => out.push(`  ${i + 1}. ${o.label}`)); }
  out.push(c.dim(L(':q leave · :x stop · Enter sends a message', ':q 나가기 · :x 중지 · Enter 로 메시지 전송')));
  process.stdout.write('\x1b[2J\x1b[H' + out.join('\n') + '\n');
  prompt();
}

function list(head: string, items: { line: string; open: () => Promise<void> }[]) {
  console.log(c.dim(head));
  items.forEach((x, i) => console.log(`${c.dim(String(i + 1).padStart(3))} ${x.line}`));
  if (!items.length) console.log(c.dim(L('  (nothing)', '  (없음)')));
  rows = items.map((x) => ({ open: x.open }));
}

async function attach(id: string) {
  attached = id;
  render();
}

async function projectRows(project: string): Promise<SessionRow[]> {
  const [live, past] = await Promise.all([get<LiveRow[]>('/api/sessions'), get<Past[]>(`/api/history?cwd=${encodeURIComponent(project)}&agent=all&limit=60`)]);
  const mine = live.filter((s) => inFolder(s, project)).map((s) => ({ ...s, status: 'running', lastActivity: s.createdAt }));
  const titles = new Map(past.map((p) => [p.sessionId, p.customTitle || p.summary]));
  return sessionRows(mine, past, (s) => titles.get(s.agentSessionId ?? '') ?? L('open session', '열린 세션'));
}
async function openRow(project: string, r: SessionRow) {
  if (r.live) { follow(r.live, r.agent, project); await attach(r.live); return; }
  // The server does not replay a resumed conversation: its saved history is loaded here (Claude), as the app does.
  let preload: ChatItem[] = [];
  if (r.agent === 'claude' && r.resume) {
    try { preload = itemsFromHistory(await get(`/api/history/${encodeURIComponent(r.resume)}?cwd=${encodeURIComponent(project)}`)); } catch { /* history is optional */ }
  }
  const id = await startSession(project, r.agent, r.resume);
  sessions.set(id, { ...(sessions.get(id) ?? blank(id, r.agent, project)), items: preload, title: r.title, agentSessionId: r.resume });
  follow(id, r.agent, project);
  await attach(id);
}

function run(cmdline: string, cwd: string, args: string[]): Promise<void> {
  return new Promise((resolve) => {
    if (!inputDone) rl.pause();
    const child = spawn(cmdline, args, { cwd, stdio: 'inherit' });
    child.on('exit', () => { if (!inputDone) rl.resume(); resolve(); });
    child.on('error', (e) => { console.log(c.err(e.message)); if (!inputDone) rl.resume(); resolve(); });
  });
}

async function exec(cmd: Command) {
  switch (cmd.kind) {
    case 'none': return;
    case 'error': console.log(c.err(L(`Not a command or alias. "help" lists commands, "ls" aliases. (${cmd.code})`, `명령어나 단축어가 아닙니다. 명령은 help, 단축어는 ls (${cmd.code})`))); return;
    case 'help':
      for (const [a, b] of [
        ['fr', L("the project's sessions (fr = a favorite's alias)", '프로젝트 세션 목록 (fr = 즐겨찾기 단축어)')], ['fr 2 · fr last', L('open a session as its plan', '세션을 계획 화면으로 열기')],
        ['fr new [cx|cl] [-w] [msg]', L('new session', '새 세션')], ['fr tm · git · fm', L('shell / Git / files of the project here', '이 터미널에서 프로젝트 셸 / Git / 파일')],
        ['ls · ps · /words', L('aliases · open sessions · search', '단축어 · 열린 세션 · 대화 검색')], ['2', L('open row 2 of the last list', '마지막 목록의 2번 열기')], ['quit', L('exit', '끝내기')],
      ]) console.log(`  ${a.padEnd(28)} ${c.dim(b)}`);
      console.log(c.dim(L('  Windows, presets, run, backlog and schedules are in the app (VIBE > terminal mode).', '  창 분할 · 프리셋 · 실행 · 백로그 · 예약은 앱(VIBE > 터미널 모드)에서 씁니다.')));
      return;
    case 'ls':
      list(L('Favorites and aliases', '즐겨찾기와 단축어'), favorites.map((f) => ({ line: `${c.accent((f.alias ?? '—').padEnd(6))} ${f.name}  ${c.dim(f.path)}`, open: () => exec({ kind: 'project', alias: f.alias ?? '', action: { type: 'list' } }) })));
      return;
    case 'ps': {
      const live = await get<LiveRow[]>('/api/sessions');
      list(L('Open sessions', '열린 세션'), live.map((s) => ({ line: `${c.accent(name(s.cwd).padEnd(10))} ${s.agent}  ${c.dim(ago(s.createdAt))}`, open: async () => { follow(s.id, s.agent, s.cwd); await attach(s.id); } })));
      return;
    }
    case 'search': {
      const hits = await get<{ agent: AgentId; sessionId: string; cwd: string | null; title: string; snippet: string; lastModified: number }[]>(`/api/history/search?q=${encodeURIComponent(cmd.query)}`);
      list(L(`Conversations with "${cmd.query}"`, `"${cmd.query}" 가 들어간 대화`), hits.map((h) => ({
        line: `${c.accent(name(h.cwd ?? '~').padEnd(10))} ${fit(h.title, 40).padEnd(40)} ${c.dim(fit(h.snippet.replace(/\s+/g, ' '), 50))}`,
        open: () => openRow(h.cwd ?? process.cwd(), { key: h.sessionId, agent: h.agent, title: h.title, resume: h.sessionId, at: h.lastModified }),
      })));
      return;
    }
    case 'project': {
      if (cmd.host) { console.log(c.err(L('Remote hosts are in the app.', '원격 호스트는 앱에서 씁니다.'))); return; }
      const f = favorites.find((x) => x.alias === cmd.alias);
      if (!f) { console.log(c.err(L(`No favorite has the alias "${cmd.alias}".`, `"${cmd.alias}" 단축어를 가진 즐겨찾기가 없습니다.`))); return; }
      const a = cmd.action;
      if (a.type === 'list') {
        const r = await projectRows(f.path);
        list(L(`${name(f.path)}: open sessions first, then past ones`, `${name(f.path)}: 열린 세션, 그다음 지난 세션`), r.map((x) => ({ line: `${x.live ? c.ok('●') : ' '} ${x.agent.padEnd(6)} ${fit(x.title, 70)} ${c.dim(ago(x.at))}`, open: () => openRow(f.path, x) })));
        return;
      }
      if (a.type === 'open' || a.type === 'last') {
        const r = (await projectRows(f.path))[a.type === 'last' ? 0 : a.index - 1];
        if (!r) { console.log(c.err(L('No such session in the list.', '목록에 그 세션이 없습니다.'))); return; }
        await openRow(f.path, r);
        return;
      }
      if (a.type === 'new') {
        let cwd = f.path;
        if (a.worktree) cwd = ((await send('/api/worktree/create', 'POST', { cwd: f.path })) as { path: string }).path;
        const agent: AgentId = a.agent ?? 'claude';
        const id = await startSession(cwd, agent);
        follow(id, agent, cwd);
        if (a.text) wsSend({ type: 'session.send', sessionId: id, text: a.text });
        await attach(id);
        return;
      }
      if (a.type === 'tool') {
        if (a.tool === 'tm') { console.log(c.dim(L('exit returns to Vibrato', 'exit 하면 Vibrato 로 돌아옵니다'))); await run(process.env.SHELL || 'sh', f.path, ['-l']); return; }
        if (a.tool === 'git') { await run('git', f.path, ['status', '-sb']); await run('git', f.path, ['log', '--oneline', '--graph', '-15']); return; }
        if (a.tool === 'fm') { await run('ls', f.path, ['-la']); return; }
      }
      console.log(c.dim(L('That one is in the app (VIBE > terminal mode).', '그 기능은 앱(VIBE > 터미널 모드)에서 씁니다.')));
      return;
    }
    default:
      console.log(c.dim(L('That one is in the app (VIBE > terminal mode).', '그 기능은 앱(VIBE > 터미널 모드)에서 씁니다.')));
  }
}

/** A line typed while a session is on screen: an answer, a ":" command, or a message to it. */
function sessionLine(line: string) {
  const s = attached ? sessions.get(attached) : null;
  if (!s) { attached = null; return false; }
  const v = line.trim();
  const approval = [...s.items].reverse().find((it): it is Extract<ChatItem, { kind: 'approval' }> => it.kind === 'approval' && !it.decision);
  const question = [...s.items].reverse().find((it): it is Extract<ChatItem, { kind: 'question' }> => it.kind === 'question' && !it.resolved);
  if (approval && /^[yna]$/i.test(v)) {
    const d = v.toLowerCase() === 'y' ? 'allow' : v.toLowerCase() === 'a' ? 'allow_always' : 'deny';
    wsSend({ type: 'session.approve', sessionId: s.id, requestId: approval.id, decision: d });
    return true;
  }
  if (question && /^\d$/.test(v) && question.questions.length === 1) {
    const q = question.questions[0];
    const o = q.options[Number(v) - 1];
    if (o) { wsSend({ type: 'session.answer', sessionId: s.id, requestId: question.id, answers: { [q.question]: o.label } }); return true; }
  }
  if (v === ':q') { attached = null; console.log(''); return true; }
  if (v === ':x') { wsSend({ type: 'session.interrupt', sessionId: s.id }); return true; }
  if (v.startsWith(':')) { attached = null; void handle(v.slice(1)); return true; }
  if (v) wsSend({ type: 'session.send', sessionId: s.id, text: v });
  return true;
}

async function handle(line: string) {
  const v = line.trim();
  if (v) {
    history = pushHistory(history, v);
    void send('/api/term', 'PATCH', { historyAdd: v }).catch(() => {});
  }
  if (v === 'quit' || v === 'exit') { closing = true; ws?.close(); process.exit(0); }
  try {
    if (/^\d+$/.test(v) && rows[Number(v) - 1]) await rows[Number(v) - 1].open();
    else await exec(parseCommand(v));
  } catch (e) { console.log(c.err((e as Error).message)); }
  if (!attached) prompt();
}

async function main() {
  try {
    favorites = (await get<{ favorites: Favorite[] }>('/api/favorites')).favorites;
    history = (await get<{ history: string[] }>('/api/term')).history;
    await connect();
  } catch (e) {
    console.error(L(`Cannot reach the Vibrato server on port ${PORT}: start the app first (or set VIBRATO_PORT).`, `포트 ${PORT} 의 Vibrato 서버에 연결할 수 없습니다. 앱을 먼저 켜 주세요 (또는 VIBRATO_PORT 지정).`), (e as Error).message);
    process.exit(1);
  }
  // readline keeps its own history newest-first.
  (rl as unknown as { history: string[] }).history = [...history].reverse();
  console.log(c.bold('vibrato') + c.dim(L(' · type an alias (ls lists them) or help', ' · 단축어를 입력하세요 (목록은 ls, 도움말은 help)')));
  ready();
  prompt();
}

// Lines are handled one after another (a pasted or piped batch too); typing before the connection is up waits.
let ready: () => void = () => {};
let chain: Promise<void> = new Promise((resolve) => { ready = resolve; });
rl.on('line', (line) => {
  chain = chain.then(async () => {
    if (attached && sessionLine(line)) { if (attached) render(); else prompt(); return; }
    await handle(line);
  });
});
rl.on('close', () => { inputDone = true; void chain.then(() => { closing = true; ws?.close(); process.exit(0); }); });

void main();
