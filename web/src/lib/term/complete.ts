/** Tab completion for the terminal mode's command line. Pure (shared with tests and tui/). */

import { TOOL_KINDS } from './command.js';
import { GAME_NAMES } from './games/index.js';

export interface CompleteContext {
  aliases: readonly string[];
  presets: readonly string[];
  themes: readonly string[];
  /** Names of connected remote hosts, for "host:alias". */
  hosts?: readonly string[];
  /** Aliases on the connected remote host. */
  remoteAliases?: readonly string[];
}

const TOP_WORDS = ['help', 'ls', 'ps', 'sched', 'presets', 'save', 'load', 'all', 'theme', 'font', 'main', 'zoom', 'layout', 'game'];

export interface Completion {
  /** The input with the last word completed as far as every candidate agrees. */
  value: string;
  /** Every word the last one could become (shown when there is more than one). */
  candidates: string[];
}

function commonPrefix(list: string[]): string {
  if (!list.length) return '';
  let p = list[0];
  for (const s of list) while (!s.startsWith(p)) p = p.slice(0, -1);
  return p;
}

/** Completes the word under the cursor (the end of the input). */
export function complete(input: string, ctx: CompleteContext): Completion {
  const m = /^(.*?)(\S*)$/.exec(input) ?? ['', input, ''];
  const before = m[1];
  const word = m[2].toLowerCase();
  const prior = before.trim().split(/\s+/).filter(Boolean);
  let pool: string[] = [];
  if (prior.length === 0) {
    const colon = word.indexOf(':');
    if (colon > 0) {
      const host = word.slice(0, colon);
      pool = (ctx.remoteAliases ?? []).map((a) => `${host}:${a}`);
    } else {
      pool = [...ctx.aliases, ...TOP_WORDS, ...(ctx.hosts ?? []).map((h) => `${h}:`)];
    }
  } else if (prior.length === 1) {
    const first = prior[0].toLowerCase();
    if (first === 'load') pool = [...ctx.presets];
    else if (first === 'theme') pool = [...ctx.themes];
    else if (first === 'layout') pool = ['cols', 'spiral'];
    else if (first === 'game') pool = [...GAME_NAMES];
    else if (!TOP_WORDS.includes(first)) pool = ['new', 'last', ...TOOL_KINDS, ...ctx.presets];
  } else if (prior.length === 2 && prior[1].toLowerCase() === 'new') {
    pool = ['cx', 'cl', '-w'];
  }
  const candidates = [...new Set(pool)].filter((c) => c.startsWith(word)).sort();
  if (!candidates.length) return { value: input, candidates: [] };
  const done = candidates.length === 1 ? candidates[0] + (candidates[0].endsWith(':') ? '' : ' ') : commonPrefix(candidates);
  return { value: before + (done.length >= word.length ? done : word), candidates: candidates.length > 1 ? candidates : [] };
}

/** Command history kept per window: newest last, no adjacent duplicates, at most `max`. */
export function pushHistory(list: readonly string[], line: string, max = 200): string[] {
  const v = line.trim();
  if (!v) return [...list];
  const next = list[list.length - 1] === v ? [...list] : [...list, v];
  return next.slice(-max);
}
