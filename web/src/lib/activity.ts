import type { ChatItem, ChatSession } from './chatStore';
import { t } from './i18n';

/** What a running session is doing right now (the chat's status line, the plan's step in progress); null when idle. */
export function sessionActivity(session: ChatSession): string | null {
  const running = session.status === 'running' || session.status === 'compacting';
  if (!running) return null;
  if (session.status === 'compacting') return t('activity.compacting');
  const items = session.items;
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind === 'user') break;
    if (it.kind === 'approval' && !it.decision) return t('activity.waitingApproval');
    if (it.kind === 'question' && !it.resolved) return t('activity.waitingAnswer');
  }
  let openTool: Extract<ChatItem, { kind: 'tool' }> | undefined;
  for (let i = items.length - 1; i >= 0 && !openTool; i--) { const it = items[i]; if (it.kind === 'tool' && !it.done) openTool = it; }
  if (openTool) {
    const isSub = ['Agent', 'Task', 'SubAgent'].includes(openTool.name);
    const detail = (() => { const i = (openTool.input ?? {}) as Record<string, unknown>; const v = i.command ?? i.file_path ?? i.pattern ?? i.query ?? i.description ?? ''; return String(v).split('\n')[0].slice(0, 60); })();
    return `${isSub ? t('activity.subagent') : t('activity.running', { tool: openTool.name })}${detail ? ` · ${detail}` : ''}`;
  }
  const last = items[items.length - 1];
  if (last?.kind === 'assistant' && last.streaming && !last.text) return t('activity.thinking');
  return t('activity.working');
}
