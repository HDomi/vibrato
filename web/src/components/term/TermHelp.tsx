import { useEffect, useRef } from 'react';
import { t, useLang } from '../../lib/i18n';
import { keyLabel } from '../../platform/strings';
import { KeyText } from './text';

/** Shortcut and command reference of the terminal mode, in groups (the header's "?" and the `help` window). */
export function termHelpGroups(): { title: string; rows: [string, string][]; commands?: boolean }[] {
  const k = (s: string) => keyLabel(s);
  return [
    {
      title: t('term.help.group.windows'),
      rows: [
        [`${k('⌘T')} · ${k('⌘W')}`, t('term.help.newClose')],
        [`${k('⇧⌘')}←↑→↓`, t('term.help.moveFocus')],
        [`${k('⌥⌘')}←↑→↓`, t('term.help.swap')],
        [`${k('⌘\\')} · layout`, t('term.help.columns')],
        [t('term.help.dragKey'), t('term.help.drag')],
        [`${k('⇧⌘↩')} · main`, t('term.help.mainOnly')],
        [`${k('⌘↩')} · zoom`, t('term.help.zoom')],
        [`${k('⌘1')}…9`, t('term.help.goto')],
        [`${k('⌘[')} · ${k('⌘]')}`, t('term.help.resize')],
        [`${k('⌥⌘=')} · ${k('⌥⌘-')}`, t('term.help.font')],
        [k('⇧⌘T'), t('term.help.toggle')],
      ],
    },
    {
      title: t('term.help.group.line'),
      rows: [
        [k('⌘K'), t('term.help.cmd')],
        [k('⌘J'), t('term.help.shell')],
        ['!command', t('term.help.bang')],
        ['Tab', t('term.help.tab')],
        ['↑ ↓', t('term.help.history')],
        ['Esc', t('term.help.esc')],
      ],
    },
    {
      title: t('term.help.group.lists'),
      rows: [
        ['↑ ↓ · Enter · 2⏎', t('term.help.listOpen')],
        ['Home End PgUp PgDn', t('term.help.listJump')],
        ['y · n · a', t('term.help.approve')],
        ['1…9', t('term.help.answer')],
        ['Ctrl+C', t('term.help.stop')],
      ],
    },
    {
      title: t('term.help.group.commands'),
      commands: true,
      rows: [
        ['fr · fr 2 · fr last', t('term.help.open')],
        ['fr new [cx|cl] [-w] [msg]', t('term.help.new')],
        ['fr tm · fm · git · run · bl', t('term.help.tools')],
        ['fr dev · save · load · presets', t('term.help.preset')],
        ['ls · ps · sched · /words', t('term.help.lists')],
        ['> 2 · all <msg>', t('term.help.send')],
        ['theme · font', t('term.help.look')],
        ['game lang · mine · snake · spider · merge · block · puzzle', t('term.help.game')],
        ['home:fr …', t('term.help.remote')],
      ],
    },
  ];
}

/** The header's "?" popover in terminal mode. Closes on Esc or a click outside. */
export default function TermHelpPopover({ onClose, anchor }: { onClose: () => void; anchor: React.RefObject<HTMLElement | null> }) {
  useLang();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node) && !anchor.current?.contains(e.target as Node)) onClose(); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.isComposing) { e.stopPropagation(); onClose(); } };
    window.addEventListener('mousedown', away);
    window.addEventListener('keydown', esc, true);
    return () => { window.removeEventListener('mousedown', away); window.removeEventListener('keydown', esc, true); };
  }, [onClose, anchor]);
  return (
    <div ref={box} role="dialog" aria-label={t('term.help.title')}
      className="titlebar-nodrag glass-pop term-root absolute left-0 top-full mt-2 z-50 w-[min(860px,calc(100vw-120px))] max-h-[75vh] overflow-y-auto p-4 rounded-xl text-[12px] leading-relaxed">
      <div className="term-accent mb-2">{t('term.help.title')}</div>
      <div className="grid grid-cols-2 gap-x-8 gap-y-3">
        {termHelpGroups().map((g) => (
          <section key={g.title}>
            <div className="term-dim mb-0.5">{g.title}</div>
            <div className="grid grid-cols-[max-content_1fr] gap-x-3">
              {g.rows.map(([a, b]) => (
                <div key={a} className="contents">
                  <span className="whitespace-nowrap">{g.commands ? <span className="term-accent">{a}</span> : <KeyText text={a} />}</span>
                  <span className="term-dim min-w-0">{b}</span>
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
