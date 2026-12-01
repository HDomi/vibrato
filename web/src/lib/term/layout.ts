/**
 * The terminal mode's panes and their spiral layout. Pure data and math (no DOM), shared with tests and tui/.
 *
 * Spiral: each new pane splits the last one, turning clockwise inward.
 *   1 pane: whole area. 2: [1 | 2]. 3: the right half splits, 2 on top, 3 below.
 *   4: the bottom-right splits, 3 keeps the right, 4 goes left. 5: that left part splits, 4 below, 5 on top. ...
 */

import type { ToolKind } from './command.js';

export type PaneKind = 'prompt' | 'sessions' | 'session' | ToolKind | 'ps' | 'sched' | 'search' | 'help' | 'ls' | 'presets';

export interface PaneTarget {
  /** Remote host name (the connected one) for a remote session pane. */
  host?: string;
  /** Project folder (absolute, the host's own format). */
  project?: string;
  sessionId?: string;
}

export interface Pane {
  id: string;
  kind: PaneKind;
  target: PaneTarget;
  /** Kind-specific text: the search query, the folder a file pane shows. */
  arg?: string;
}

export interface TermLayout {
  panes: Pane[];
  /** ratios[i]: share of the area at split i that pane i keeps (0.2 – 0.8). Missing entries are 0.5. */
  ratios: number[];
  focus: string | null;
  /** A pane shown alone over the whole area (⌘Enter), the others kept as they are. */
  zoom: string | null;
}

export interface Rect { x: number; y: number; w: number; h: number }

export const MAX_PANES = 9;
export const MIN_RATIO = 0.2;
export const MAX_RATIO = 0.8;

export const emptyLayout = (): TermLayout => ({ panes: [], ratios: [], focus: null, zoom: null });

/** Rectangles (fractions of the whole area) for `n` panes in spiral order. */
export function spiralRects(n: number, ratios: readonly number[] = []): Rect[] {
  const out: Rect[] = [];
  let area: Rect = { x: 0, y: 0, w: 1, h: 1 };
  for (let i = 0; i < n; i++) {
    if (i === n - 1) { out.push(area); break; }
    const r = clampRatio(ratios[i] ?? 0.5);
    const { x, y, w, h } = area;
    switch (i % 4) {
      case 0: out.push({ x, y, w: w * r, h }); area = { x: x + w * r, y, w: w * (1 - r), h }; break; // pane left, rest right
      case 1: out.push({ x, y, w, h: h * r }); area = { x, y: y + h * r, w, h: h * (1 - r) }; break; // pane top, rest below
      case 2: out.push({ x: x + w * (1 - r), y, w: w * r, h }); area = { x, y, w: w * (1 - r), h }; break; // pane right, rest left
      default: out.push({ x, y: y + h * (1 - r), w, h: h * r }); area = { x, y, w, h: h * (1 - r) }; break; // pane below, rest on top
    }
  }
  return out;
}

export function clampRatio(r: number): number {
  return Math.min(MAX_RATIO, Math.max(MIN_RATIO, Number.isFinite(r) ? r : 0.5));
}

let seq = 0;
export function paneId(): string {
  seq = (seq + 1) % 1e6;
  return `p${Date.now().toString(36)}${seq.toString(36)}`;
}

/** Adds a pane after the others (it becomes the focused one). Null when the layout is full. */
export function addPane(l: TermLayout, pane: Omit<Pane, 'id'> & { id?: string }): TermLayout | null {
  if (l.panes.length >= MAX_PANES) return null;
  const p: Pane = { ...pane, id: pane.id ?? paneId() };
  return { ...l, panes: [...l.panes, p], focus: p.id, zoom: null };
}

/** Removes a pane; focus moves to the one before it (or the new first). The split ratios after it shift down. */
export function closePane(l: TermLayout, id: string): TermLayout {
  const i = l.panes.findIndex((p) => p.id === id);
  if (i < 0) return l;
  const panes = l.panes.filter((p) => p.id !== id);
  const ratios = l.ratios.filter((_, k) => k !== i);
  const focus = l.focus === id ? (panes[Math.max(0, i - 1)]?.id ?? null) : l.focus;
  return { panes, ratios, focus, zoom: l.zoom === id ? null : l.zoom };
}

/** A pane that turns into another kind drops its old `arg` (a shell id is not a folder) unless a new one is given. */
export function replacePane(l: TermLayout, id: string, next: Partial<Omit<Pane, 'id'>>): TermLayout {
  return {
    ...l,
    panes: l.panes.map((p) => {
      if (p.id !== id) return p;
      const merged: Pane = { ...p, ...next, target: next.target ?? p.target };
      if (next.kind && next.kind !== p.kind && !('arg' in next)) delete merged.arg;
      return merged;
    }),
  };
}

export function toggleZoom(l: TermLayout, id: string | null = l.focus): TermLayout {
  if (!id) return l;
  return { ...l, zoom: l.zoom === id ? null : id };
}

export type Dir = 'left' | 'right' | 'up' | 'down';

/** The pane next to `id` in direction `dir`: the nearest whose rectangle lies that way and overlaps on the other axis. */
export function neighbor(l: TermLayout, id: string, dir: Dir): string | null {
  const rects = spiralRects(l.panes.length, l.ratios);
  const i = l.panes.findIndex((p) => p.id === id);
  if (i < 0) return null;
  const a = rects[i];
  const eps = 1e-6;
  let best: { id: string; d: number } | null = null;
  rects.forEach((b, k) => {
    if (k === i) return;
    const overlapsY = b.y < a.y + a.h - eps && b.y + b.h > a.y + eps;
    const overlapsX = b.x < a.x + a.w - eps && b.x + b.w > a.x + eps;
    let d = Infinity;
    if (dir === 'left' && overlapsY && b.x + b.w <= a.x + eps) d = a.x - (b.x + b.w);
    if (dir === 'right' && overlapsY && b.x >= a.x + a.w - eps) d = b.x - (a.x + a.w);
    if (dir === 'up' && overlapsX && b.y + b.h <= a.y + eps) d = a.y - (b.y + b.h);
    if (dir === 'down' && overlapsX && b.y >= a.y + a.h - eps) d = b.y - (a.y + a.h);
    if (d === Infinity) return;
    // Among equally near panes, prefer the one closest to this pane's middle on the other axis.
    const cross = dir === 'left' || dir === 'right' ? Math.abs((b.y + b.h / 2) - (a.y + a.h / 2)) : Math.abs((b.x + b.w / 2) - (a.x + a.w / 2));
    const score = d * 10 + cross;
    if (!best || score < best.d) best = { id: l.panes[k].id, d: score };
  });
  return (best as { id: string; d: number } | null)?.id ?? null;
}

/** Swaps two panes' places (their contents move; the split ratios stay). */
export function swapPanes(l: TermLayout, a: string, b: string): TermLayout {
  const i = l.panes.findIndex((p) => p.id === a);
  const k = l.panes.findIndex((p) => p.id === b);
  if (i < 0 || k < 0 || i === k) return l;
  const panes = [...l.panes];
  [panes[i], panes[k]] = [panes[k], panes[i]];
  return { ...l, panes };
}

/**
 * Grows (delta > 0) or shrinks the pane: changes the split it owns (the last pane, which owns none,
 * changes the split before it the other way round).
 */
export function resizePane(l: TermLayout, id: string, delta: number): TermLayout {
  const n = l.panes.length;
  const i = l.panes.findIndex((p) => p.id === id);
  if (i < 0 || n < 2) return l;
  const split = i < n - 1 ? i : n - 2;
  const sign = i < n - 1 ? 1 : -1;
  const ratios = Array.from({ length: n - 1 }, (_, k) => clampRatio(l.ratios[k] ?? 0.5));
  ratios[split] = clampRatio(ratios[split] + sign * delta);
  return { ...l, ratios };
}

/** Makes the pane the main one: first in the spiral, the largest area. The others keep their order. */
export function promotePane(l: TermLayout, id: string): TermLayout {
  const i = l.panes.findIndex((p) => p.id === id);
  if (i <= 0) return i === 0 ? { ...l, focus: id } : l;
  const panes = [l.panes[i], ...l.panes.filter((p) => p.id !== id)];
  return { ...l, panes, focus: id };
}

/** Moves focus to the pane at 1-based position `n`. */
export function focusNth(l: TermLayout, n: number): TermLayout {
  const p = l.panes[n - 1];
  return p ? { ...l, focus: p.id, zoom: l.zoom && l.zoom !== p.id ? p.id : l.zoom } : l;
}

/** Drops anything malformed from a stored layout (an older version, a hand-edited file). */
export function sanitizeLayout(v: unknown): TermLayout {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<TermLayout>;
  const panes = (Array.isArray(o.panes) ? o.panes : []).filter((p): p is Pane => !!p && typeof p === 'object' && typeof (p as Pane).id === 'string' && typeof (p as Pane).kind === 'string')
    .slice(0, MAX_PANES).map((p) => ({ id: p.id, kind: p.kind, target: p.target && typeof p.target === 'object' ? { ...p.target } : {}, ...(typeof p.arg === 'string' ? { arg: p.arg } : {}) }));
  const ratios = (Array.isArray(o.ratios) ? o.ratios : []).slice(0, Math.max(0, panes.length - 1)).map((r) => clampRatio(Number(r)));
  const ids = new Set(panes.map((p) => p.id));
  return { panes, ratios, focus: o.focus && ids.has(o.focus) ? o.focus : panes[0]?.id ?? null, zoom: o.zoom && ids.has(o.zoom) ? o.zoom : null };
}

// ---- presets ----

export interface PresetPane { kind: PaneKind; project?: string; sessionId?: string; host?: string }
export interface Preset { name: string; panes: PresetPane[]; ratios: number[] }

/** Built in: "dev" = the project's sessions, a shell and Git. */
export const BUILTIN_PRESETS: readonly Preset[] = [
  { name: 'dev', panes: [{ kind: 'sessions' }, { kind: 'tm' }, { kind: 'git' }], ratios: [0.55, 0.6] },
  { name: 'code', panes: [{ kind: 'sessions' }, { kind: 'fm' }, { kind: 'tm' }], ratios: [0.55, 0.5] },
];

/** The current layout as a preset (kinds, projects and sessions; prompts and search panes are left out). */
export function presetFromLayout(name: string, l: TermLayout): Preset {
  const keep = l.panes.filter((p) => p.kind !== 'prompt' && p.kind !== 'help' && p.kind !== 'search');
  return {
    name,
    panes: keep.map((p) => ({ kind: p.kind, ...(p.target.project ? { project: p.target.project } : {}), ...(p.target.sessionId ? { sessionId: p.target.sessionId } : {}), ...(p.target.host ? { host: p.target.host } : {}) })),
    ratios: l.ratios.slice(0, Math.max(0, keep.length - 1)),
  };
}

/**
 * Panes for a preset. `project` set (the "fr dev" form): every pane is for that project, sessions left to pick.
 * Unset ("load dev"): exactly what was saved.
 */
export function layoutFromPreset(p: Preset, project?: string): TermLayout {
  const panes: Pane[] = p.panes.slice(0, MAX_PANES).map((x) => ({
    id: paneId(),
    kind: project && x.kind === 'session' ? 'sessions' : x.kind,
    target: project ? { project } : { ...(x.project ? { project: x.project } : {}), ...(x.sessionId ? { sessionId: x.sessionId } : {}), ...(x.host ? { host: x.host } : {}) },
  }));
  return { panes, ratios: p.ratios.slice(0, Math.max(0, panes.length - 1)).map(clampRatio), focus: panes[0]?.id ?? null, zoom: null };
}

export function sanitizePresets(v: unknown): Preset[] {
  if (!Array.isArray(v)) return [];
  return v.filter((p): p is Preset => !!p && typeof p === 'object' && typeof (p as Preset).name === 'string' && Array.isArray((p as Preset).panes))
    .slice(0, 50)
    .map((p) => ({ name: p.name, panes: p.panes.filter((x) => x && typeof x.kind === 'string').slice(0, MAX_PANES), ratios: Array.isArray(p.ratios) ? p.ratios.map((r) => clampRatio(Number(r))) : [] }));
}
