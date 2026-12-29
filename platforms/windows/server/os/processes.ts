/* Windows gives no way to read another process's environment from the command line, so detached commands are not found. */

export interface OsProcess { pid: number; ppid: number; tag?: string }

export async function listProcesses(_envName: string): Promise<OsProcess[]> { return []; }

export async function describeProcesses(_pids: number[]): Promise<Map<number, { command: string; ageMs: number }>> { return new Map(); }
