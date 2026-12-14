import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanSchedule, dueAction, earliestNext, latestOccurrence, promptText, ScheduleError, type Schedule, type ScheduleRun } from '../server/schedule';
import { describeCron, parseCron } from '../web/src/lib/toolbox/cron';

const at = (h: number, m = 0, d = 29) => new Date(2026, 9, d, h, m).getTime();
const base = (over: Partial<Schedule> = {}): Schedule => ({
  id: 's1', name: 'n', cwd: '/tmp', agent: 'claude', skill: 'weekly-report', prompt: '', cron: '0 3 * * *', permissionMode: 'acceptEdits',
  enabled: true, graceMinutes: 720, power: 'awake', createdAt: at(0), cursor: at(0), ...over,
});

test('schedule: due on time, caught up after sleep within grace, missed beyond it', () => {
  assert.equal(dueAction(base(), at(2, 59)), null);
  assert.deepEqual(dueAction(base(), at(3, 0)), { kind: 'run', at: at(3) });
  // Woke at 09:00: six hours late, inside the 12 h grace.
  assert.deepEqual(dueAction(base(), at(9)), { kind: 'run', at: at(3) });
  // One-hour grace: 09:00 is too late; recorded once as missed.
  assert.deepEqual(dueAction(base({ graceMinutes: 60 }), at(9)), { kind: 'missed', at: at(3) });
  // Zero grace still runs what the next tick finds.
  assert.deepEqual(dueAction(base({ graceMinutes: 0 }), at(3, 1)), { kind: 'run', at: at(3) });
  // Already handled.
  assert.equal(dueAction(base({ cursor: at(3, 0) + 20000 }), at(9)), null);
  // Several passed occurrences collapse into the latest one.
  assert.deepEqual(dueAction(base({ cron: '*/15 * * * *', cursor: at(1) }), at(2, 7)), { kind: 'run', at: at(2) });
  assert.equal(latestOccurrence('0 3 * * *', at(3), at(4)), null);
});

test('schedule: prompt text, earliest next run, validation', () => {
  assert.equal(promptText({ skill: 'weekly-report', prompt: '' }), '/weekly-report');
  assert.equal(promptText({ skill: 'sweet:sweet-commit', prompt: '  --all ' }), '/sweet:sweet-commit --all');
  assert.equal(promptText({ skill: '', prompt: 'run the tests\n' }), 'run the tests');

  const list = [base({ id: 'a', cron: '0 5 * * *' }), base({ id: 'b', cron: '30 4 * * *', power: 'wake' }), base({ id: 'c', cron: '0 1 * * *', enabled: false })];
  assert.equal(earliestNext(list, at(0), ['awake', 'wake']), at(4, 30));
  assert.equal(earliestNext(list, at(0), ['wake']), at(4, 30));
  assert.equal(earliestNext(list, at(0), ['none']), null);

  const s = cleanSchedule({ cwd: '/tmp/p', agent: 'codex', skill: '/deploy', cron: '0 9 * * 1-5', permissionMode: 'auto' }, null, 1000, 'id');
  assert.equal(s.skill, 'deploy');
  assert.equal(s.permissionMode, 'default');
  assert.equal(s.name, '/deploy');
  assert.equal(s.cursor, 1000);
  assert.equal(s.power, 'awake');
  assert.throws(() => cleanSchedule({ cwd: 'rel', agent: 'claude', prompt: 'x', cron: '* * * * *' }, null, 0, 'i'), ScheduleError);
  assert.throws(() => cleanSchedule({ cwd: '/a', agent: 'claude', cron: '* * * * *' }, null, 0, 'i'), /skill or write a prompt/);
  assert.throws(() => cleanSchedule({ cwd: '/a', agent: 'claude', prompt: 'x', cron: '61 * * * *' }, null, 0, 'i'), ScheduleError);
  assert.throws(() => cleanSchedule({ cwd: '/a', agent: 'claude', skill: 'a b', cron: '* * * * *' }, null, 0, 'i'), /Invalid skill/);

  // A schedule may continue a past conversation instead of starting fresh; the title only matters with an id.
  const r = cleanSchedule({ cwd: '/a', agent: 'claude', prompt: 'go on', cron: '* * * * *', resumeSessionId: '0f2b-abc', resumeTitle: ' Fix login ' }, null, 0, 'i');
  assert.equal(r.resumeSessionId, '0f2b-abc');
  assert.equal(r.resumeTitle, 'Fix login');
  assert.equal(cleanSchedule({ cwd: '/a', agent: 'claude', prompt: 'x', cron: '* * * * *', resumeTitle: 't' }, null, 0, 'i').resumeTitle, undefined);
  assert.equal(cleanSchedule({ resumeSessionId: '' }, r, 1, 'i').resumeSessionId, undefined);
  assert.throws(() => cleanSchedule({ cwd: '/a', agent: 'claude', prompt: 'x', cron: '* * * * *', resumeSessionId: 'a b' }, null, 0, 'i'), /Invalid session id/);

  // Renaming keeps the cursor; changing the timetable or re-enabling moves it to now.
  const prev = base({ cursor: 5 });
  assert.equal(cleanSchedule({ name: 'x' }, prev, 99, 's1').cursor, 5);
  assert.equal(cleanSchedule({ cron: '0 4 * * *' }, prev, 99, 's1').cursor, 99);
  assert.equal(cleanSchedule({ enabled: true }, { ...prev, enabled: false }, 99, 's1').cursor, 99);
});

test('schedule watch: notifies status changes worth telling, never on the first poll', async () => {
  const { runTransitions } = await import('../web/src/lib/scheduleWatch');
  const run = (id: string, status: ScheduleRun['status']): ScheduleRun => ({ id, scheduleId: 's', name: 'n', cwd: '/p', agent: 'claude', trigger: 'schedule', scheduledFor: 0, startedAt: 0, status });
  assert.deepEqual(runTransitions(null, [run('a', 'done')]), []);
  const prev = new Map([['a', run('a', 'running')], ['b', run('b', 'done')]]);
  const out = runTransitions(prev, [run('a', 'waiting'), run('b', 'done'), run('c', 'missed'), run('d', 'running')]);
  assert.deepEqual(out.map((r) => [r.id, r.status]), [['a', 'waiting'], ['c', 'missed']]);
});

test('cron description: either day field may match, months, repeats, both languages', () => {
  const d = (e: string, lang: 'ko' | 'en') => describeCron(parseCron(e), lang);
  assert.equal(d('59 23 3 11 1', 'ko'), '11월 3일 또는 11월의 매주 월요일 23:59');
  assert.equal(d('59 23 3 11 1', 'en'), 'November 3 or every Monday in November at 23:59');
  assert.equal(d('0 9 * * 1-5', 'ko'), '매주 월~금 09:00');
  assert.equal(d('0 9 * * 1-5', 'en'), 'Every Mon–Fri at 09:00');
  assert.equal(d('0 3 1 * *', 'ko'), '매월 1일 03:00');
  assert.equal(d('0 3 1 * *', 'en'), 'Day 1 of every month at 03:00');
  assert.equal(d('30 18 * 11 *', 'ko'), '11월 매일 18:30');
  assert.equal(d('*/15 9-18 * * 1-5', 'ko'), '매주 월~금 09:00~18:59 사이 15분마다');
  assert.equal(d('*/15 9-18 * * 1-5', 'en'), 'Every 15 minutes between 09:00 and 18:59, every Mon–Fri');
  assert.equal(d('0 */6 * * *', 'ko'), '6시간마다 정각');
  assert.equal(d('0 */6 * * *', 'en'), 'Every 6 hours at :00');
  assert.equal(d('0 * * * *', 'ko'), '매시 정각');
  // "0,30" is two clock minutes, not "every 30 minutes"; "*/30" is the repeat.
  assert.equal(d('0,30 9,18 * * *', 'ko'), '매일 09:00 · 09:30 · 18:00 · 18:30');
  assert.equal(d('*/30 9,18 * * *', 'ko'), '9, 18시에 30분마다');
  assert.equal(d('* * * * *', 'en'), 'Every minute');
  assert.equal(d('0 9 * * 1,3,5', 'ko'), '매주 월, 수, 금요일 09:00');
  assert.equal(d('@yearly', 'en'), 'January 1 at 00:00');
  assert.equal(d('59 23 3 11 *', 'ko'), '11월 3일 23:59');
});

test('schedule: discord webhook setting and message format', async () => {
  const { discordMessage } = await import('../server/schedule');
  const hook = 'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz_ABCDEF-123';

  const input = { cwd: '/tmp/p', agent: 'claude', prompt: 'hi', cron: '0 9 * * *' };
  assert.equal(cleanSchedule({ ...input, discordWebhook: ` ${hook} ` }, null, 1000, 'id').discordWebhook, hook);
  assert.equal(cleanSchedule(input, null, 1000, 'id').discordWebhook, undefined);
  assert.throws(() => cleanSchedule({ ...input, discordWebhook: 'https://example.com/hook' }, null, 1000, 'id'), ScheduleError);
  // Clearing the field on update removes it.
  const prev = cleanSchedule({ ...input, discordWebhook: hook }, null, 1000, 'id');
  assert.equal(cleanSchedule({ discordWebhook: '' }, prev, 2000, 'id').discordWebhook, undefined);

  const t = new Date(2026, 10, 7, 9, 5).getTime();
  assert.equal(discordMessage('주간보고', 'start', t), '⏰ [Vibrato Scheduler]\n\n작업이름: 주간보고\n작업 여부: 🟢 시작\n작업 시작 시간: 2026.11.07 09:05\n----------------------------------------');
  assert.equal(discordMessage('x', 'done', t).split('\n').join('|').replace(/\|\|작업이름: x/, ''), '⏰ [Vibrato Scheduler]|작업 여부: ✅ 완료|작업 완료 시간: 2026.11.07 09:05|----------------------------------------');
  assert.equal(discordMessage('x', 'stop', t).split('\n').join('|').replace(/\|\|작업이름: x/, ''), '⏰ [Vibrato Scheduler]|작업 여부: 🔴 중지|작업 중지 시간: 2026.11.07 09:05|----------------------------------------');
});

test('schedule: slack workflow webhook, toggles and long content parts', async () => {
  const { slackVars, notifyTargets } = await import('../server/schedule');
  const { validSlackWebhook, sendSlack, splitText } = await import('../server/slack');
  const slack = 'https://hooks.slack.com/triggers/T01ABCDEF/1234567890123/0123456789abcdef0123456789abcdef';
  const discord = 'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz_ABCDEF-123';
  assert.ok(validSlackWebhook(slack));
  assert.ok(validSlackWebhook('https://hooks.slack.com/workflows/T01ABCDEF/A02BCDEFG/123456789012345678/abcdefABCDEF1234'));
  assert.ok(!validSlackWebhook('https://hooks.slack.com.evil.com/triggers/T01/123/abc'));
  assert.ok(!validSlackWebhook('https://hooks.slack.com/triggers/../../x'));

  const input = { cwd: '/tmp/p', agent: 'claude', prompt: 'hi', cron: '0 9 * * *' };
  assert.throws(() => cleanSchedule({ ...input, slackWebhook: discord }, null, 1000, 'id'), /Slack/);
  const both = cleanSchedule({ ...input, discordWebhook: discord, slackWebhook: slack, discordEnabled: false, slackEnabled: true }, null, 1000, 'id');
  assert.deepEqual(notifyTargets(both), { discord: undefined, slack });
  // Saved before the toggles: a set URL counts as on.
  assert.deepEqual(notifyTargets(cleanSchedule({ ...input, discordWebhook: discord }, null, 1000, 'id')), { discord, slack: undefined });
  // Switched off, the URL is kept.
  assert.equal(cleanSchedule({ slackEnabled: false }, both, 2000, 'id').slackWebhook, slack);

  const t = new Date(2026, 11, 15, 9, 5).getTime();
  assert.deepEqual(slackVars('주간보고', 'done', t, '끝났습니다'), [{ title: '✅ 작업 완료', date: '2026.12.15 09.05', sc_title: '주간보고', content: '끝났습니다' }]);
  assert.equal(slackVars('x', 'start', t, '  ')[0].content, '-');

  const long = Array.from({ length: 120 }, (_, i) => `${i} ${'가'.repeat(40)}`).join('\n');
  const parts = slackVars('x', 'done', t, long);
  assert.ok(parts.length > 1 && parts.every((p) => p.content.length <= 1900));
  assert.equal(parts[0].title, `✅ 작업 완료 (1/${parts.length})`);
  assert.equal(parts.map((p) => p.content).join('\n'), long);
  // Cut at a line break, and never inside a surrogate pair.
  assert.ok(parts[0].content.endsWith('가'));
  assert.ok(splitText('😀'.repeat(1000), 1901).every((p) => !/[\uD800-\uDBFF]$/.test(p)));
  // A runaway answer is cut after five parts.
  const capped = splitText('a'.repeat(20000));
  assert.equal(capped.length, 5);
  assert.ok(capped[4].endsWith('…(생략)') && capped[4].length <= 1900);

  let sent: { url: string; body: unknown } | null = null;
  await sendSlack(slack, parts[0], async (u, init) => { sent = { url: u, body: JSON.parse(init.body) }; return { ok: true, status: 200 }; });
  assert.deepEqual(sent, { url: slack, body: parts[0] });
  await assert.rejects(sendSlack(slack, {}, async () => ({ ok: false, status: 400 })), /Slack answered 400/);
  await assert.rejects(sendSlack(discord, {}, async () => ({ ok: true, status: 200 })), /Not a Slack/);
});
