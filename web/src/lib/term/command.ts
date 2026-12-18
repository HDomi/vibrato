/**
 * The terminal mode's command line (VIBE > terminal mode). Pure: no DOM, no React, so the server, the tests
 * and the text client (tui/) share it.
 *
 *   fr                project "fr" (a favorite's alias): its sessions
 *   fr 2 | fr last    open its 2nd / latest session
 *   fr new [cx|cl] [-w] [message]   new session (Codex / Claude, own worktree), optionally sending a first message
 *   fr tm|fm|git|run|bl             a shell, files, Git, run panel or backlog for the project
 *   fr <preset>       the preset's panes for this project
 *   home:fr ...       the same on the connected remote host (sessions only)
 *   help | ls | ps | sched | save <name> | load <name> | presets | all <message> | theme <name> | font <size|+|->
 *   main (this window becomes the big one) | zoom (this window alone / back)
 *   layout [cols|spiral]   three columns (from 3 windows, new ones spiral in the third) or the spiral; bare: toggle
 *   game <name>       a text game in this window (lang: type the falling words, mine: find the mines, snake, spider: patience, merge: join the tiles, block: break the bricks, puzzle: slide the numbers into order)
 *   /words            search past conversations
 *   > 2               send this pane's selection (file, diff, terminal output) to pane 2's session
 */

export type ToolKind = 'tm' | 'fm' | 'git' | 'run' | 'bl';
export const TOOL_KINDS: readonly ToolKind[] = ['tm', 'fm', 'git', 'run', 'bl'];

export type AgentPick = 'claude' | 'codex';

export type ProjectAction =
  | { type: 'list' }
  | { type: 'open'; index: number }
  | { type: 'last' }
  | { type: 'new'; agent?: AgentPick; worktree?: boolean; text?: string }
  | { type: 'tool'; tool: ToolKind }
  | { type: 'preset'; name: string };

export type Command =
  | { kind: 'none' }
  | { kind: 'help' }
  | { kind: 'ls' }
  | { kind: 'ps' }
  | { kind: 'sched' }
  | { kind: 'presets' }
  | { kind: 'main' }
  | { kind: 'zoom' }
  | { kind: 'layout'; mode: 'columns' | 'spiral' | 'toggle' }
  | { kind: 'game'; name: string }
  | { kind: 'save'; name: string }
  | { kind: 'load'; name: string }
  | { kind: 'all'; text: string }
  | { kind: 'theme'; name: string }
  | { kind: 'font'; size: number | '+' | '-' }
  | { kind: 'search'; query: string }
  | { kind: 'send'; pane: number }
  | { kind: 'project'; host?: string; alias: string; action: ProjectAction }
  | { kind: 'error'; code: CommandError; detail?: string };

export type CommandError = 'usage.save' | 'usage.load' | 'usage.all' | 'usage.theme' | 'usage.font' | 'usage.search' | 'usage.send' | 'usage.layout' | 'usage.game' | 'badAlias';

/** First words the command line keeps for itself; a favorite's alias cannot be one of these. */
export const RESERVED: readonly string[] = ['help', 'ls', 'ps', 'sched', 'presets', 'save', 'load', 'all', 'theme', 'font', 'main', 'zoom', 'layout', 'game', 'new', 'last'];

/** A preset name: same shape as an alias, and not a word the second position already means. */
const PRESET_RE = /^[a-z][a-z0-9-]{0,23}$/;
const AGENT_WORDS: Record<string, AgentPick> = { cx: 'codex', codex: 'codex', cl: 'claude', claude: 'claude' };

/** Splits off the first `n` whitespace-separated words; `rest` keeps the remaining text as typed (inner spacing too). */
function words(input: string, n: number): { head: string[]; rest: string } {
  const head: string[] = [];
  let rest = input.trimStart();
  while (head.length < n && rest) {
    const m = /^(\S+)\s*/.exec(rest);
    if (!m) break;
    head.push(m[1]);
    rest = rest.slice(m[0].length);
  }
  return { head, rest };
}

export function parseCommand(raw: string): Command {
  const input = raw.trim();
  if (!input) return { kind: 'none' };
  if (input.startsWith('/')) {
    const query = input.slice(1).trim();
    return query ? { kind: 'search', query } : { kind: 'error', code: 'usage.search' };
  }
  if (input.startsWith('>')) {
    const n = Number(input.slice(1).trim());
    return Number.isInteger(n) && n >= 1 && n <= 9 ? { kind: 'send', pane: n } : { kind: 'error', code: 'usage.send' };
  }
  const { head: [first], rest } = words(input, 1);
  const word = first.toLowerCase();
  switch (word) {
    case 'help': case '?': return { kind: 'help' };
    case 'ls': return { kind: 'ls' };
    case 'ps': return { kind: 'ps' };
    case 'sched': return { kind: 'sched' };
    case 'presets': return { kind: 'presets' };
    case 'main': return { kind: 'main' };
    case 'zoom': return { kind: 'zoom' };
    case 'game': {
      const name = rest.trim().toLowerCase();
      return name ? { kind: 'game', name } : { kind: 'error', code: 'usage.game' };
    }
    case 'layout': {
      const m = rest.trim().toLowerCase();
      if (!m) return { kind: 'layout', mode: 'toggle' };
      if (m === 'cols' || m === 'columns' || m === '3') return { kind: 'layout', mode: 'columns' };
      if (m === 'spiral' || m === 'fib') return { kind: 'layout', mode: 'spiral' };
      return { kind: 'error', code: 'usage.layout' };
    }
    case 'save': case 'load': {
      const name = rest.trim().toLowerCase();
      if (!PRESET_RE.test(name)) return { kind: 'error', code: word === 'save' ? 'usage.save' : 'usage.load' };
      return { kind: word, name };
    }
    case 'all': return rest.trim() ? { kind: 'all', text: rest.trim() } : { kind: 'error', code: 'usage.all' };
    case 'theme': {
      const name = rest.trim().toLowerCase();
      return name ? { kind: 'theme', name } : { kind: 'error', code: 'usage.theme' };
    }
    case 'font': {
      const v = rest.trim();
      if (v === '+' || v === '-') return { kind: 'font', size: v };
      const n = Number(v);
      return Number.isInteger(n) && n >= 9 && n <= 28 ? { kind: 'font', size: n } : { kind: 'error', code: 'usage.font' };
    }
  }
  // "host:alias": a project on the connected remote host.
  let host: string | undefined;
  let alias = word;
  const colon = word.indexOf(':');
  if (colon > 0) { host = word.slice(0, colon); alias = word.slice(colon + 1); }
  if (!/^[a-z]{2,16}$/.test(alias)) return { kind: 'error', code: 'badAlias', detail: first };
  return { kind: 'project', ...(host ? { host } : {}), alias, action: parseAction(rest) };
}

function parseAction(text: string): ProjectAction {
  const { head: [second], rest } = words(text, 1);
  if (!second) return { type: 'list' };
  const w = second.toLowerCase();
  if (/^\d+$/.test(w) && Number(w) >= 1) return { type: 'open', index: Number(w) };
  if (w === 'last') return { type: 'last' };
  if ((TOOL_KINDS as readonly string[]).includes(w)) return { type: 'tool', tool: w as ToolKind };
  if (w === 'new') {
    let agent: AgentPick | undefined;
    let worktree = false;
    let left = rest;
    // Flags come first, in any order; the first other word starts the message.
    for (;;) {
      const { head: [flag], rest: after } = words(left, 1);
      if (!flag) break;
      const f = flag.toLowerCase();
      if (!agent && AGENT_WORDS[f]) { agent = AGENT_WORDS[f]; left = after; continue; }
      if (!worktree && (f === '-w' || f === 'wt')) { worktree = true; left = after; continue; }
      break;
    }
    const msg = left.trim();
    return { type: 'new', ...(agent ? { agent } : {}), ...(worktree ? { worktree } : {}), ...(msg ? { text: msg } : {}) };
  }
  if (PRESET_RE.test(w)) return { type: 'preset', name: w };
  return { type: 'list' };
}

export type AliasProblem = 'format' | 'reserved' | 'taken';

/** Why `alias` cannot name a favorite (other than `self`), or null when it can. Empty means "no alias". */
export function aliasProblem(alias: string, favorites: readonly { path: string; alias?: string }[], self?: string): AliasProblem | null {
  if (!/^[a-z]{2,16}$/.test(alias)) return 'format';
  if (RESERVED.includes(alias)) return 'reserved';
  if (favorites.some((f) => f.path !== self && f.alias === alias)) return 'taken';
  return null;
}

/** Normalizes what was typed into an alias field: lowercase, trimmed. */
export function normalizeAlias(v: string): string {
  return v.trim().toLowerCase();
}
