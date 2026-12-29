import { run } from '../shell.js';

/* macOS: the process table from ps, with one environment variable of each process where it is readable. */

/** `tag`: the value of the environment variable asked for. */
export interface OsProcess { pid: number; ppid: number; tag?: string }

/** Parses `ps -Eww -axo pid=,ppid=,command=`: the environment follows the arguments on the same line. */
export function parseProcesses(text: string, envName: string): OsProcess[] {
  const tag = new RegExp(` ${envName}=([\\w-]+)(?= |$)`);
  const out: OsProcess[] = [];
  for (const line of text.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s/.exec(line);
    if (!m) continue;
    const value = tag.exec(line)?.[1];
    out.push({ pid: Number(m[1]), ppid: Number(m[2]), ...(value ? { tag: value } : {}) });
  }
  return out;
}

/** ps `etime`: [[dd-]hh:]mm:ss. */
export function parseElapsed(text: string): number {
  const m = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(text);
  if (!m) return 0;
  const [d, h, min, s] = m.slice(1).map((x) => Number(x ?? 0));
  return (((d * 24 + h) * 60 + min) * 60 + s) * 1000;
}

/**
 * Every process with its parent. The system hides the environment of its own binaries (/bin/sh, sleep), so those
 * come without a tag. Empty when ps failed.
 */
export async function listProcesses(envName: string): Promise<OsProcess[]> {
  // The output holds other processes' environments: only the tag is kept, and nothing of it is logged.
  const r = await run('/bin/ps', ['-Eww', '-axo', 'pid=,ppid=,command='], 10000);
  return r.ok ? parseProcesses(r.stdout, envName) : [];
}

/** Command line and age of the given processes; ones that ended are left out. */
export async function describeProcesses(pids: number[]): Promise<Map<number, { command: string; ageMs: number }>> {
  const out = new Map<number, { command: string; ageMs: number }>();
  const r = await run('/bin/ps', ['-ww', '-o', 'pid=,etime=,command=', '-p', pids.join(',')], 10000);
  for (const line of r.stdout.split('\n')) {
    const m = /^\s*(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (m) out.set(Number(m[1]), { command: m[3].trim(), ageMs: parseElapsed(m[2]) });
  }
  return out;
}
