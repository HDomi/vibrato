import path from 'node:path';
import fs from 'node:fs/promises';
import type { Hono } from 'hono';
import { CONFIG_DIR } from './config.js';
import { sanitizeLayout, sanitizePresets, type Preset, type TermLayout } from '../web/src/lib/term/layout.js';
import { pushHistory } from '../web/src/lib/term/complete.js';

/**
 * The VIBE terminal mode's own state: the window layout, saved presets, command history, theme and font size.
 * A file of its own beside config.json (`~/.vibrato/term.json`): the layout changes often, and keeping it out of
 * the main config spares that file the writes. The text client (tui/) reads and writes the same state.
 */
export interface TermState {
  layout: TermLayout;
  presets: Preset[];
  history: string[];
  theme: string;
  fontSize: number;
}

const FILE = () => path.join(CONFIG_DIR, 'term.json');
export const TERM_THEMES = ['default', 'green', 'amber', 'mono'] as const;
const DEFAULT_FONT = 13;

export function cleanTermState(v: unknown): TermState {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<TermState>;
  const font = Number(o.fontSize);
  return {
    layout: sanitizeLayout(o.layout),
    presets: sanitizePresets(o.presets),
    history: Array.isArray(o.history) ? o.history.filter((x): x is string => typeof x === 'string').slice(-200).map((x) => x.slice(0, 2000)) : [],
    theme: typeof o.theme === 'string' && (TERM_THEMES as readonly string[]).includes(o.theme) ? o.theme : 'default',
    fontSize: Number.isInteger(font) && font >= 9 && font <= 28 ? font : DEFAULT_FONT,
  };
}

let chain: Promise<unknown> = Promise.resolve();
/** One read-modify-write at a time, so two quick saves cannot drop each other's fields. */
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => {});
  return run;
}

export async function loadTermState(): Promise<TermState> {
  try { return cleanTermState(JSON.parse(await fs.readFile(FILE(), 'utf8'))); } catch { return cleanTermState(null); }
}

async function write(state: TermState) {
  await fs.mkdir(CONFIG_DIR, { recursive: true });
  const tmp = `${FILE()}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(state, null, 2));
  await fs.rename(tmp, FILE());
}

/** Merges the given fields (each cleaned) into the stored state. `historyAdd` appends one command line. */
export function updateTermState(patch: Partial<TermState> & { historyAdd?: string }): Promise<TermState> {
  return exclusive(async () => {
    const cur = await loadTermState();
    const next = cleanTermState({
      ...cur,
      ...(patch.layout !== undefined ? { layout: patch.layout } : {}),
      ...(patch.presets !== undefined ? { presets: patch.presets } : {}),
      ...(patch.history !== undefined ? { history: patch.history } : {}),
      ...(patch.theme !== undefined ? { theme: patch.theme } : {}),
      ...(patch.fontSize !== undefined ? { fontSize: patch.fontSize } : {}),
    });
    if (typeof patch.historyAdd === 'string') next.history = pushHistory(next.history, patch.historyAdd.slice(0, 2000));
    await write(next);
    return next;
  });
}

export function registerTermRoutes(app: Hono) {
  app.get('/api/term', async (c) => c.json(await loadTermState()));
  app.patch('/api/term', async (c) => c.json(await updateTermState(await c.req.json())));
}
