import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DetachedCommands, findDetached, processTree, scanDue } from '../server/detached';
import { parseElapsed, parseProcesses } from '../server/os/processes';
import { ClaudeSession } from '../server/agents/claude';
import { CodexSession } from '../server/agents/codex';
import type { TaskInfo } from '../server/agents/types';

test('only trees that left the server are detached, reported by their topmost process', () => {
  const procs = [
    { pid: 10, ppid: 1 }, // the server
    { pid: 20, ppid: 10, tag: 'a' }, { pid: 21, ppid: 20, tag: 'a' }, // CLI and a tool call under it
    { pid: 30, ppid: 1 }, { pid: 31, ppid: 30, tag: 'a' }, { pid: 32, ppid: 31, tag: 'a' }, // sh (hidden) -> npm -> vite
    { pid: 40, ppid: 1, tag: 'b' }, { pid: 50, ppid: 1 },
  ];
  const got = findDetached(procs, 10);
  assert.deepEqual([...got].map(([k, v]) => [k, [...v]]), [['a', [30]], ['b', [40]]]);
  assert.deepEqual(processTree(procs, 30), [32, 31, 30]);
});

test('ps output: tag from the environment part, elapsed time in every form', () => {
  assert.deepEqual(parseProcesses('   12     1 node a.js HOME=/x VIBRATO_SESSION_ID=ab-1 LANG=C\n 13 12 sleep 5', 'VIBRATO_SESSION_ID'), [{ pid: 12, ppid: 1, tag: 'ab-1' }, { pid: 13, ppid: 12 }]);
  assert.equal(parseElapsed('00:07'), 7000);
  assert.equal(parseElapsed('01:02:03'), 3723000);
  assert.equal(parseElapsed('2-00:00:01'), 172801000);
});

test('scans run during a turn, rarely while a found command runs between turns, and otherwise not at all', () => {
  assert.equal(scanDue(true, false, 10_000), true);
  assert.equal(scanDue(true, true, 5_000), false);
  assert.equal(scanDue(false, true, 30_000), false);
  assert.equal(scanDue(false, true, 60_000), true);
  assert.equal(scanDue(false, false, 3_600_000), false);
});

/** A stand-in CLI that leaves a nohup command behind, as an agent's Bash call would, and stays up itself. */
for (const agent of ['claude', 'codex'] as const) {
  test(`${agent}: a nohup command is found, belongs to its session and can be stopped`, { timeout: 40000 }, async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'vib-detached-'));
    const pidFile = path.join(dir, 'pid'); const cli = path.join(dir, agent);
    // Ignores SIGTERM, so the test also covers the kill that follows.
    writeFileSync(path.join(dir, 'dev.cjs'), `process.on('SIGTERM', () => {}); require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => {}, 60000);`);
    writeFileSync(cli, `#!/bin/sh\n/bin/sh -c 'nohup "${process.execPath}" "${dir}/dev.cjs" >/dev/null 2>&1 &'\nexec cat >/dev/null\n`);
    chmodSync(cli, 0o755);
    const session = agent === 'claude' ? new ClaudeSession({ cwd: dir, claudePath: cli }) : new CodexSession({ cwd: dir, codexPath: cli });
    const events: TaskInfo[] = [];
    const watch = new DetachedCommands(() => [session.id, 'someone-else'], (id, task) => { assert.equal(id, session.id); events.push(task); });
    let pid = 0;
    try {
      session.start();
      for (let i = 0; i < 60 && !events.length; i++) { await new Promise((r) => setTimeout(r, 250)); await watch.scan(); }
      pid = Number(readFileSync(pidFile, 'utf8'));
      assert.equal(events.length, 1);
      assert.deepEqual([events[0].id, events[0].status, events[0].type, events[0].detached], [`proc-${pid}`, 'running', 'local_bash', true]);
      assert.match(events[0].description, /dev\.cjs/);
      await watch.stop(session.id, events[0].id);
      if (events.length < 2) await watch.scan();
      assert.equal(events[1]?.status, 'stopped');
      assert.throws(() => process.kill(pid, 0));
    } finally {
      watch.close();
      if (pid) try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
      await session.close().catch(() => {});
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
