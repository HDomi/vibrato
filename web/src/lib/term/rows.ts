/** Rows the terminal mode lists: a project's sessions (open and past), and every open session for `ps`. Pure. */

export interface LiveLike {
  id: string; agent: 'claude' | 'codex'; cwd: string; agentSessionId?: string; title?: string; status: string;
  lastActivity?: number; worktree?: { origin?: string; root?: string; path?: string; branch?: string };
}
export interface PastLike { agent: 'claude' | 'codex'; sessionId: string; summary: string; customTitle?: string; lastModified: number }

export interface SessionRow {
  key: string;
  agent: 'claude' | 'codex';
  title: string;
  /** Open session id (live in this app). */
  live?: string;
  /** CLI session to resume when it is not open. */
  resume?: string;
  at: number;
}

/** Open sessions first (most recent first), then past ones not already open. */
export function sessionRows(live: readonly LiveLike[], past: readonly PastLike[], titleOf: (s: LiveLike) => string): SessionRow[] {
  const open = [...live].sort((a, b) => (b.lastActivity ?? 0) - (a.lastActivity ?? 0)).map((s) => ({ key: s.id, agent: s.agent, title: titleOf(s), live: s.id, at: s.lastActivity ?? 0 }));
  const openIds = new Set(live.map((s) => s.agentSessionId).filter(Boolean));
  const old = past.filter((p) => !openIds.has(p.sessionId)).sort((a, b) => b.lastModified - a.lastModified)
    .map((p) => ({ key: `${p.agent}:${p.sessionId}`, agent: p.agent, title: (p.customTitle || p.summary || p.sessionId).split('\n')[0], resume: p.sessionId, at: p.lastModified }));
  return [...open, ...old];
}

/** True when the session belongs to the project folder (its own folder or a worktree made from it). */
export function inFolder(s: Pick<LiveLike, 'cwd' | 'worktree'>, project: string): boolean {
  return s.cwd === project || s.worktree?.origin === project;
}

/** "3m", "2h", "5d" since `at`. */
export function ago(at: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

/** Fits text into `width` terminal columns (wide CJK characters count as two). */
export function fit(text: string, width: number): string {
  let w = 0;
  let out = '';
  for (const ch of text) {
    const cw = /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/.test(ch) ? 2 : 1;
    if (w + cw > width) return width > 1 ? out.slice(0, -1) + '…' : out;
    out += ch;
    w += cw;
  }
  return out;
}
