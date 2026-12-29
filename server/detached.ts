import type { TaskInfo } from './agents/types.js';
import { describeProcesses, listProcesses, type OsProcess } from './os/processes.js';

/*
 * Commands an agent left running outside its CLI's own bookkeeping (`npm run dev &`, `nohup ...`). The CLI does not
 * report them, so every session's CLI process carries its session id in an environment variable: whatever it starts
 * inherits it, however it is detached, and the process list tells which session it came from.
 */

export const SESSION_ENV = 'VIBRATO_SESSION_ID';
const SCAN_EVERY_MS = 4000;
/** Younger ones are left out: a helper that is about to exit should not flash in the UI. */
const MIN_AGE_MS = 2000;
const KILL_AFTER_MS = 3000;

/**
 * Per session, the topmost process of each tree that no longer hangs off `self` (this server, which started the CLIs).
 * Anything still under a CLI is a tool call in progress, an MCP server or a task the CLI reports itself.
 */
export function findDetached(procs: OsProcess[], self: number): Map<string, Set<number>> {
  const parent = new Map(procs.map((p) => [p.pid, p.ppid]));
  const out = new Map<string, Set<number>>();
  for (const p of procs) {
    if (!p.tag) continue;
    let top = p.pid;
    const seen = new Set<number>();
    while (top !== self && !seen.has(top)) {
      seen.add(top);
      const up = parent.get(top);
      if (!up || up <= 1 || !parent.has(up)) break;
      top = up;
    }
    if (top === self) continue;
    let roots = out.get(p.tag);
    if (!roots) out.set(p.tag, (roots = new Set()));
    roots.add(top);
  }
  return out;
}

/** A process and everything below it, children first. */
export function processTree(procs: OsProcess[], root: number): number[] {
  const out: number[] = [];
  const seen = new Set<number>();
  const visit = (pid: number) => {
    if (seen.has(pid)) return;
    seen.add(pid);
    for (const p of procs) if (p.ppid === pid) visit(p.pid);
    out.push(pid);
  };
  visit(root);
  return out;
}

function signal(pids: number[], sig: NodeJS.Signals) {
  for (const pid of pids) if (pid > 1 && pid !== process.pid) try { process.kill(pid, sig); } catch { /* already gone */ }
}

export class DetachedCommands {
  /** Running ones by session id, then task id. */
  private known = new Map<string, Map<string, { pid: number; task: TaskInfo }>>();
  private stopping = new Set<string>();
  private scanning: Promise<void> | null = null;
  private timer: NodeJS.Timeout;

  /** `sessions`: ids of the sessions worth looking at; no scan runs while there are none. */
  constructor(private sessions: () => string[], private emit: (sessionId: string, task: TaskInfo) => void) {
    this.timer = setInterval(() => void this.scan().catch((err) => console.warn(`[vibrato] process scan failed: ${(err as Error).message}`)), SCAN_EVERY_MS);
    this.timer.unref();
  }

  close() { clearInterval(this.timer); }

  /** The client dropped its task list (or the session is gone): report whatever still runs afresh. */
  forget(sessionId: string) { this.known.delete(sessionId); }

  scan(): Promise<void> {
    return (this.scanning ??= this.scanOnce().finally(() => { this.scanning = null; }));
  }

  private async scanOnce() {
    const ids = this.sessions();
    if (!ids.length) return;
    const procs = await listProcesses(SESSION_ENV);
    // A failed listing says nothing about what is running.
    if (!procs.length) return;
    const found = findDetached(procs, process.pid);
    const fresh = ids.flatMap((id) => [...(found.get(id) ?? [])].filter((pid) => !this.known.get(id)?.has(taskId(pid))));
    const info = fresh.length ? await describeProcesses(fresh) : new Map<number, { command: string; ageMs: number }>();
    const now = Date.now();
    for (const id of ids) {
      const roots = found.get(id) ?? new Set<number>();
      const mine = this.known.get(id) ?? new Map<string, { pid: number; task: TaskInfo }>();
      for (const [key, k] of mine) {
        if (roots.has(k.pid)) continue;
        mine.delete(key);
        this.emit(id, { ...k.task, status: this.stopping.delete(key) ? 'stopped' : 'completed', endedAt: now });
      }
      for (const pid of roots) {
        const d = info.get(pid);
        if (!d || d.ageMs < MIN_AGE_MS) continue;
        const task: TaskInfo = { id: taskId(pid), type: 'local_bash', description: d.command.slice(0, 300), status: 'running', background: true, detached: true, startedAt: now - d.ageMs };
        mine.set(task.id, { pid, task });
        this.emit(id, task);
      }
      if (mine.size) this.known.set(id, mine); else this.known.delete(id);
    }
  }

  /** Ends the command and everything it started; what ignores SIGTERM is killed. */
  async stop(sessionId: string, id: string) {
    const k = this.known.get(sessionId)?.get(id);
    if (!k) throw new Error('That command is not running any more.');
    // Look again right before the signal: a pid may have been reused since the last scan.
    const tree = async () => {
      const procs = await listProcesses(SESSION_ENV);
      return findDetached(procs, process.pid).get(sessionId)?.has(k.pid) ? processTree(procs, k.pid) : [];
    };
    this.stopping.add(id);
    signal(await tree(), 'SIGTERM');
    for (const until = Date.now() + KILL_AFTER_MS; Date.now() < until;) {
      await new Promise((r) => setTimeout(r, 200));
      if (!(await tree()).length) break;
    }
    signal(await tree(), 'SIGKILL');
    await this.scanning;
    await this.scan();
  }
}

const taskId = (pid: number) => `proc-${pid}`;
/** Whether a task id names a detached command (as opposed to a task of the CLI). */
export const isDetachedTask = (id: string) => id.startsWith('proc-');
