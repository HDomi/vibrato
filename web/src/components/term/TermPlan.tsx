import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { imageSrc } from '../../lib/api';
import type { Attachment, TaskInfo } from '../../lib/agent';
import type { ChatItem } from '../../lib/chatStore';
import { t, useLang } from '../../lib/i18n';
import { buildPlan, liveTasksByTurn, noteLine, sharePlan, type PlanStep, type PlanTurn, type TurnTasks } from '../../lib/planView';
import { subagentsIn } from '../../lib/subagents';
import { shortTokens, splitTasks, taskKind } from '../../lib/taskGraph';
import { useThrottled } from '../../lib/throttle';
import { useClock } from '../../lib/clock';
import { summarizeInput, STREAM_RENDER_MS } from '../ChatItems';
import { openLightbox } from '../Lightbox';
import { useCreatedFiles } from '../PlanView';
import { Act, dur, Kbd, Mark, Rule, Spin } from './text';

type Item<K extends ChatItem['kind']> = Extract<ChatItem, { kind: K }>;

interface Props {
  items: ChatItem[];
  cwd: string;
  running: boolean;
  tasks?: Record<string, TaskInfo>;
  /** What the agent is doing right now, under the step in progress. */
  activity: string | null;
  onApprove: (requestId: string, decision: 'allow' | 'allow_always' | 'deny', message?: string) => void;
  onAnswer: (requestId: string, answers: Record<string, string>) => void;
  /** A remote host's session: its files are not on this computer. */
  remote?: boolean;
  /** Right under the last request (the line that talks to the session). */
  footer?: ReactNode;
}

const openFile = (path: string) => window.dispatchEvent(new CustomEvent('vibe:open-file', { detail: { path } }));

/**
 * The session's requests as plain terminal text (terminal mode): a rule per request, the plan as a [x] / [>] / [ ]
 * checklist with what each step did and took, the live activity on an ASCII spinner, approvals and questions with
 * their keys, the result and the files made. The same data as PlanView, without icons, cards or bars.
 */
function TermPlan({ items, cwd, running, tasks, activity, onApprove, onAnswer, remote = false, footer }: Props) {
  useLang();
  const lastPlan = useRef<{ items: ChatItem[]; turns: PlanTurn[] } | null>(null);
  const turns = useMemo(() => {
    const built = buildPlan(items);
    const prev = lastPlan.current;
    const shared = prev ? sharePlan(prev.items, prev.turns, items, built) : built;
    lastPlan.current = { items, turns: shared };
    return shared;
  }, [items]);
  const turnTasks = useMemo(() => liveTasksByTurn(turns, tasks), [turns, tasks]);
  const now = useClock(running);
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const footerBox = useRef<HTMLDivElement>(null);
  const toBottom = () => { const el = scroller.current; if (el) el.scrollTop = el.scrollHeight; };
  // Follows new output while at the bottom, like a terminal; scrolled up, it stays put.
  useEffect(() => {
    const el = content.current; if (!el) return;
    const ro = new ResizeObserver(() => { if (stick.current) toBottom(); });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const asked = turns.filter((x) => x.user).length;
  const lastAsked = useRef(asked);
  useEffect(() => { if (asked > lastAsked.current) { stick.current = true; toBottom(); } lastAsked.current = asked; }, [asked]);
  const shown = turns.filter((x) => x.user);
  return (
    <div ref={scroller} tabIndex={-1} className="absolute inset-0 overflow-y-auto outline-none" data-term-plan=""
      onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24; }}
      // A key typed while the plan (not the line) has the focus, after a click in it: the line takes it, at the bottom.
      onKeyDown={(e) => {
        const target = e.target as HTMLElement;
        if (e.metaKey || e.ctrlKey || e.altKey || e.key.length !== 1 || target.closest('textarea, input, [contenteditable="true"]')) return;
        const line = footerBox.current?.querySelector<HTMLElement>('textarea, input');
        if (!line) return;
        stick.current = true;
        line.focus();
        requestAnimationFrame(toBottom);
      }}>
      <div ref={content} className="px-2 py-1">
        {shown.length === 0 && <div className="term-dim">{t('term.plan.empty')}</div>}
        {shown.map((turn, i) => {
          const live = running && turn === turns[turns.length - 1];
          return (
            <TurnText key={turn.id} n={i + 1} turn={turn} cwd={cwd} live={live} remote={remote} tasks={turnTasks.get(turn.id)} allTasks={live || turnTasks.get(turn.id) ? tasks : undefined}
              activity={live ? activity : null} now={live ? now : 0} onApprove={onApprove} onAnswer={onAnswer} />
          );
        })}
        {/* Typing (or pasting, or composing Korean) on the line brings the view back down to it and follows again. */}
        {footer && <div ref={footerBox} className="mt-1" onInputCapture={() => { stick.current = true; requestAnimationFrame(toBottom); }}>{footer}</div>}
      </div>
    </div>
  );
}

export default memo(TermPlan);

/** Pictures and files sent with a message: names to click (pictures open large, files open in a file window). */
function Attached({ list, remote }: { list: Attachment[]; remote: boolean }) {
  if (!list.length) return null;
  return (
    <div className="pl-2 flex flex-wrap gap-x-3">
      {list.map((a) => {
        const label = `[${a.kind === 'image' ? t('term.plan.image') : t('term.plan.file')}] ${a.name}`;
        if (remote) return <span key={a.path} className="term-dim">{label}</span>;
        const ext = a.name.slice(a.name.lastIndexOf('.'));
        return <Act key={a.path} className="term-dim hover:text-[var(--term-accent)]" title={a.path}
          onClick={() => (a.kind === 'image' ? openLightbox(imageSrc(a.path, ext), a.name) : openFile(a.path))}>{label}</Act>;
      })}
    </div>
  );
}

interface TurnProps {
  n: number; turn: PlanTurn; cwd: string; live: boolean; remote: boolean; tasks?: TurnTasks; allTasks?: Record<string, TaskInfo>;
  activity: string | null; now: number;
  onApprove: Props['onApprove']; onAnswer: Props['onAnswer'];
}

const TurnText = memo(function TurnText({ n, turn, cwd, live, remote, tasks, allTasks, activity, now, onApprove, onAnswer }: TurnProps) {
  useLang();
  const created = useCreatedFiles(turn, cwd);
  const done = turn.steps.filter((s) => s.status === 'completed').length;
  const total = turn.steps.length;
  const split = splitTasks(tasks?.all ?? []);
  const agents = split.agents.length;
  const commands = split.commands.length;
  const ended = turn.result ? (turn.result.ok ? 'done' : 'failed') : live ? (turn.pending.length ? 'waiting' : 'running') : total && done < total ? 'stopped' : null;
  const wrapping = live && total > 0 && done === total;
  const writing = wrapping && turn.hasResult && !!turn.answer;
  const state = ended === 'running' && wrapping ? 'writing' : ended;
  const marked = turn.steps.findIndex((s) => s.status === 'in_progress');
  const current = live ? (marked >= 0 ? marked : turn.steps.findIndex((s) => s.status !== 'completed')) : -1;
  const lines = (turn.user?.text ?? '').split('\n').map((l) => l.trimEnd()).filter((l) => l.trim());
  const showAnswer = turn.answer && (!live || writing);
  const answer = useThrottled(turn.answer ?? '', STREAM_RENDER_MS, writing);
  const latest = live && !total ? noteLine(turn.texts[turn.texts.length - 1] ?? null, 200) : null;
  const files = new Set(turn.changes.flatMap((c) => c.files.map((f) => f.path)));
  const verify = turn.verify[turn.verify.length - 1];
  const stateCls = state === 'done' ? 'term-ok' : state === 'failed' ? 'term-err' : state === 'stopped' || !state ? 'term-dim' : 'term-warn';
  const right = (
    <>
      {agents > 0 && <span className="term-accent">{t('term.plan.agents', { n: agents })} · </span>}
      {commands > 0 && <span className="term-accent">{t('plan.state.commands', { n: commands })} · </span>}
      {state && <span className={stateCls}>{t(`plan.state.${state}`)}</span>}
      {total > 0 && <span className="term-dim"> · {done}/{total}</span>}
    </>
  );
  return (
    <section className={n > 1 ? 'mt-3' : ''} data-plan-turn={turn.id}>
      <Rule right={right}>#{n}</Rule>
      {lines.map((l, i) => <div key={i} className={`whitespace-pre-wrap break-words ${i === 0 ? '' : 'term-dim'}`}>{i === 0 ? <><span className="term-accent">{'> '}</span>{l}</> : `  ${l}`}</div>)}
      <Attached list={turn.user?.attachments ?? []} remote={remote} />
      {turn.additionItems.map((a) => (
        <div key={a.itemId}>
          <div className="whitespace-pre-wrap break-words"><span className="term-warn">{t('term.plan.addition')} </span>{a.text.replace(/\s+/g, ' ').trim()}</div>
          <Attached list={a.attachments} remote={remote} />
        </div>
      ))}
      {total > 0 && (
        <div className="mt-1">
          {turn.steps.map((s, i) => (
            <StepText key={s.key} step={s} index={i} current={i === current} live={live} activity={activity} now={now} tasks={tasks?.byStep.get(i)} allTasks={allTasks} />
          ))}
          {turn.removed.map((s) => <div key={`x-${s.key}`} className="term-dim line-through pl-4 truncate">{s.content}</div>)}
          {turn.revisions.map((r) => (
            <div key={r.itemId} className="term-dim pl-4">{t('term.plan.revised', { n: r.n })}{r.reason ? `: ${r.reason}` : ''}</div>
          ))}
          {wrapping && !writing && <div className="flex gap-1"><Spin /><span>{t('plan.writingResult')}</span>{activity && <span className="term-dim truncate">{activity}</span>}</div>}
        </div>
      )}
      {total === 0 && live && (
        <div className="mt-1">
          <div className="flex gap-1"><Spin /><span>{t('plan.planning')}</span></div>
          {latest && <div className="term-dim pl-2 line-clamp-2">{latest}</div>}
          {activity && <div className="term-dim pl-2 truncate">{activity}</div>}
        </div>
      )}
      {!!tasks?.unplaced.length && <div className="pl-4"><TaskText tasks={tasks.unplaced} /></div>}
      {turn.pending.map((p) => p.kind === 'approval'
        ? <ApprovalText key={p.id} item={p as Item<'approval'>} onDecide={(d, m) => onApprove(p.id, d, m)} />
        : <QuestionText key={p.id} item={p as Item<'question'>} onAnswer={(a) => onAnswer(p.id, a)} />)}
      {showAnswer && (
        <div className="mt-1">
          <div className={writing ? 'term-warn' : 'term-dim'}>{writing ? <><Spin /> {t('plan.writingResult')}</> : `${t('plan.result')}:`}</div>
          <div className="whitespace-pre-wrap break-words pl-2">{answer}</div>
        </div>
      )}
      {created.length > 0 && (
        <div className="mt-1">
          <div className="term-dim">{t('plan.created')}: {created.length}</div>
          {created.map((p) => (
            <div key={p} className="pl-2 truncate"><span className="term-ok">+ </span>
              {remote ? <span>{p}</span> : <Act className="hover:text-[var(--term-accent)]" title={t('term.plan.openFile')} onClick={() => openFile(p)}>{p}</Act>}
            </div>
          ))}
        </div>
      )}
      {(files.size > 0 || verify || turn.result || turn.commits.length > 0) && (
        <div className="mt-1 term-dim flex flex-wrap gap-x-2">
          {files.size > 0 && <span>{t('plan.changes', { n: files.size })}</span>}
          {turn.commits.map((h) => <Act key={h} className="term-accent" title={t('plan.copyHash')} onClick={() => void navigator.clipboard.writeText(h)}>commit {h}</Act>)}
          {turn.pushed && <span className="term-ok">{t('plan.pushed')}</span>}
          {verify && <span className={verify.status === 'passed' ? 'term-ok' : verify.status === 'failed' ? 'term-err' : ''}>{t(`verify.${verify.status}`)}</span>}
          {turn.result && <span>{dur(turn.result.durationMs)}{turn.result.turnCostUsd ? ` · $${turn.result.turnCostUsd.toFixed(3)}` : ''}</span>}
        </div>
      )}
    </section>
  );
});

/** One step: mark, number, role, title; then what it did (a., b.), what it took, and live, what is happening now. */
function StepText({ step, index, current, live, activity, now, tasks, allTasks }: { step: PlanStep; index: number; current: boolean; live: boolean; activity: string | null; now: number; tasks?: TaskInfo[]; allTasks?: Record<string, TaskInfo> }) {
  const subagents = useMemo(() => subagentsIn(step.items, allTasks), [step.items, allTasks]);
  const agentTokens = subagents.reduce((n, sa) => n + (sa.totalTokens ?? 0), 0);
  const others = tasks?.filter((x) => !subagents.some((sa) => sa.toolUseId === x.toolUseId));
  const done = step.status === 'completed';
  const working = current && live;
  const title = current && step.activeForm ? step.activeForm : step.content;
  const note = done || current ? noteLine(step.note, 240) : null;
  const mark = step.skipped ? 'skipped' : done ? 'done' : current ? 'now' : 'todo';
  const s = step.stats;
  const end = working ? Math.max(now, step.endedAt ?? 0) : step.endedAt;
  const ms = step.startedAt && end ? end - step.startedAt : 0;
  const parts: { text: string; bad?: boolean }[] = [];
  if (done || current) {
    if (s.commands) parts.push({ text: t('plan.stat.commands', { n: s.commands }) });
    if (s.failed) parts.push({ text: t('plan.stat.failed', { n: s.failed }), bad: true });
    if (s.denied) parts.push({ text: t('plan.stat.denied', { n: s.denied }), bad: true });
    if (s.errors) parts.push({ text: t('plan.stat.errors', { n: s.errors }), bad: true });
    if (s.files.length) parts.push({ text: t('plan.stat.files', { n: s.files.length }) });
    if (step.evidence?.checks) parts.push({ text: t('plan.stat.checks', { n: step.evidence.checks }), bad: step.evidence.lastCheckFailed });
    if (s.reads) parts.push({ text: t('plan.stat.reads', { n: s.reads }) });
    if (s.subagents) parts.push({ text: t('plan.stat.agents', { n: s.subagents }) });
    if (agentTokens) parts.push({ text: t('plan.stat.agentTokens', { n: shortTokens(agentTokens) }) });
    if (ms >= 1000) parts.push({ text: dur(ms) });
  }
  const entries = step.entries.length > 1 ? step.entries : null;
  return (
    <div data-plan-step={step.role ?? ''}>
      <div className={`flex gap-1 ${working ? '' : done ? '' : current ? '' : 'term-dim'}`}>
        <Mark state={mark} />
        <span className="shrink-0 term-dim">{index + 1}.</span>
        {step.role && <span className="shrink-0 term-accent">[{step.role}]</span>}
        <span className={`min-w-0 break-words ${working ? 'term-warn' : ''}`}>{title}{step.entries.length > 1 ? <span className="term-dim"> x{step.entries.length}</span> : null}</span>
      </div>
      <div className="pl-4">
        {entries
          ? entries.slice(-4).map((e, i) => (
            <div key={i} className={`line-clamp-2 ${e.skipped ? 'term-warn' : 'term-dim'}`}>{String.fromCharCode(97 + Math.max(0, entries.length - 4) + i)}. {e.title && e.title !== step.content ? `${e.title} · ` : ''}{e.note}</div>
          ))
          : note && <div className={`line-clamp-2 ${step.skipped ? 'term-warn' : 'term-dim'}`}>{step.skipped ? `${t('plan.skipped')} ` : 'a. '}{note}</div>}
        {parts.length > 0 && (
          <div className="term-dim">{parts.map((p, i) => <span key={i} className={p.bad ? 'term-err' : undefined}>{i > 0 ? ' · ' : ''}{p.text}</span>)}</div>
        )}
        {working && activity && <div className="flex gap-1 min-w-0"><Spin /><span className="truncate term-dim">{activity}</span></div>}
        {subagents.map((sa) => (
          <div key={sa.toolUseId} className="flex gap-1 min-w-0">
            {sa.status === 'running' ? <Spin className="term-accent" /> : <span className={sa.status === 'completed' ? 'term-ok' : sa.status === 'failed' ? 'term-err' : 'term-dim'}>{sa.status === 'completed' ? '+' : sa.status === 'failed' ? '!' : '-'}</span>}
            <span className="shrink-0 term-accent">{sa.kind}</span>
            <span className="truncate term-dim">{sa.description.split('\n')[0]}</span>
            {sa.startedAt && <span className="shrink-0 ml-auto term-dim">{dur((sa.endedAt ?? now ?? Date.now()) - sa.startedAt)}</span>}
          </div>
        ))}
        {!!others?.length && <TaskText tasks={others} />}
      </div>
    </div>
  );
}

/** Background tasks still running: kind, what it was asked, how long. */
function TaskText({ tasks }: { tasks: TaskInfo[] }) {
  const now = useClock(true);
  return (
    <>
      {tasks.slice(0, 4).map((task) => (
        <div key={task.id} className="flex gap-1 min-w-0">
          <Spin className="term-accent" />
          <span className="shrink-0 term-accent">{taskKind(task)}</span>
          <span className="truncate term-dim">{task.description.split('\n')[0]}</span>
          <span className="shrink-0 ml-auto term-dim">{dur(now - task.startedAt)}</span>
        </div>
      ))}
      {tasks.length > 4 && <div className="term-dim">{t('plan.tasksMore', { n: tasks.length - 4 })}</div>}
    </>
  );
}

/** "? Allow Bash: npm test", then y allow · a always · n deny · deny with a reason (y / a / n also from the line, as keycaps). */
function ApprovalText({ item, onDecide }: { item: Item<'approval'>; onDecide: (d: 'allow' | 'allow_always' | 'deny', message?: string) => void }) {
  useLang();
  const summary = summarizeInput(item.toolName, item.input).split('\n');
  return (
    <div className="mt-1">
      <div><span className="term-warn">? {t('items.approval')}</span> <span>{item.toolName}</span></div>
      <div className="pl-2 term-dim whitespace-pre-wrap break-all">{summary.slice(0, 8).join('\n')}{summary.length > 8 ? '\n…' : ''}</div>
      <div className="pl-2 flex flex-wrap gap-x-3">
        <Act className="term-ok" onClick={() => onDecide('allow')}><Kbd>y</Kbd> {t('items.allow')}</Act>
        {item.canAlwaysAllow && <Act className="term-ok" onClick={() => onDecide('allow_always')}><Kbd>a</Kbd> {t('items.alwaysAllow')}</Act>}
        <Act className="term-err" onClick={() => onDecide('deny')}><Kbd>n</Kbd> {t('items.deny')}</Act>
        <Act className="term-dim" onClick={() => { const m = window.prompt(t('items.denyReason')); if (m !== null) onDecide('deny', m.trim() || undefined); }}>{t('term.plan.denyWhy')}</Act>
      </div>
    </div>
  );
}

/** The agent's questions as numbered options; one single-choice question answers on a click (or its number key). */
function QuestionText({ item, onAnswer }: { item: Item<'question'>; onAnswer: (answers: Record<string, string>) => void }) {
  useLang();
  const [sel, setSel] = useState<Record<string, string[]>>({});
  const [own, setOwn] = useState<Record<string, string>>({});
  const one = item.questions.length === 1 && !item.questions[0].multiSelect;
  const pick = (q: string, label: string, multi: boolean) => {
    if (one) { onAnswer({ [q]: label }); return; }
    setSel((s) => { const cur = s[q] ?? []; return { ...s, [q]: multi ? (cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label]) : [label] }; });
  };
  const complete = item.questions.every((q) => (sel[q.question]?.length ?? 0) > 0 || own[q.question]?.trim());
  const send = () => onAnswer(Object.fromEntries(item.questions.map((q) => [q.question, own[q.question]?.trim() || (sel[q.question] ?? []).join(', ')])));
  return (
    <div className="mt-1">
      {item.questions.map((q) => (
        <div key={q.question}>
          <div><span className="term-accent">? {q.header ? `${q.header}: ` : ''}</span>{q.question}</div>
          {q.options.map((o, i) => {
            const on = (sel[q.question] ?? []).includes(o.label);
            return (
              <div key={o.label} className="pl-2">
                <Act className={on ? 'term-accent' : ''} onClick={() => pick(q.question, o.label, q.multiSelect)}>
                  {q.multiSelect ? (on ? '[x] ' : '[ ] ') : one ? <><Kbd>{i + 1}</Kbd> </> : `${i + 1}) `}{o.label}
                </Act>
                {o.description && <span className="term-dim"> - {o.description}</span>}
              </div>
            );
          })}
          <div className="pl-2">
            <Act className="term-dim" onClick={() => { const v = window.prompt(t('items.ownAnswer'), own[q.question] ?? ''); if (v === null) return; if (one && v.trim()) onAnswer({ [q.question]: v.trim() }); else setOwn((s) => ({ ...s, [q.question]: v })); }}>
              {own[q.question]?.trim() ? `${t('term.plan.ownAnswer')}: ${own[q.question]}` : t('term.plan.ownAnswer')}
            </Act>
          </div>
        </div>
      ))}
      {!one && <div className="pl-2"><Act disabled={!complete} onClick={send}>[{t('items.sendAnswers')}]</Act></div>}
    </div>
  );
}
