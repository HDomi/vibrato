import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addPane, closePane, layoutRects, setMode, toggleColumns, promotePane, emptyLayout, focusNth, layoutFromPreset, neighbor, presetFromLayout, replacePane, resizePane, sanitizeLayout, spiralRects, swapPanes, toggleZoom, MAX_PANES, type TermLayout } from '../web/src/lib/term/layout.ts';

const r = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });

test('spiral: each pane splits the last, turning clockwise inward', () => {
  assert.deepEqual(spiralRects(1), [r(0, 0, 1, 1)]);
  assert.deepEqual(spiralRects(2), [r(0, 0, 0.5, 1), r(0.5, 0, 0.5, 1)]);
  assert.deepEqual(spiralRects(3), [r(0, 0, 0.5, 1), r(0.5, 0, 0.5, 0.5), r(0.5, 0.5, 0.5, 0.5)]);
  // 4th: the bottom-right quarter splits; 3 keeps its right half, 4 takes the left.
  assert.deepEqual(spiralRects(4), [r(0, 0, 0.5, 1), r(0.5, 0, 0.5, 0.5), r(0.75, 0.5, 0.25, 0.5), r(0.5, 0.5, 0.25, 0.5)]);
  // 5th: 4's area splits; 4 goes below, 5 on top.
  assert.deepEqual(spiralRects(5)[3], r(0.5, 0.75, 0.25, 0.25));
  assert.deepEqual(spiralRects(5)[4], r(0.5, 0.5, 0.25, 0.25));
  // The rectangles always tile the whole area.
  for (let n = 1; n <= MAX_PANES; n++) {
    const area = spiralRects(n, [0.6, 0.3, 0.7]).reduce((s, x) => s + x.w * x.h, 0);
    assert.ok(Math.abs(area - 1) < 1e-9, `n=${n}`);
  }
});

function build(n: number): TermLayout {
  let l = emptyLayout();
  for (let i = 0; i < n; i++) l = addPane(l, { id: `p${i + 1}`, kind: 'prompt', target: {} })!;
  return l;
}

test('add, close, focus and zoom', () => {
  let l = build(3);
  assert.equal(l.focus, 'p3');
  l = closePane(l, 'p3');
  assert.deepEqual(l.panes.map((p) => p.id), ['p1', 'p2']);
  assert.equal(l.focus, 'p2');
  l = toggleZoom(l);
  assert.equal(l.zoom, 'p2');
  l = toggleZoom(l);
  assert.equal(l.zoom, null);
  assert.equal(focusNth(l, 1).focus, 'p1');
  assert.equal(focusNth(l, 7).focus, 'p2');
  assert.equal(addPane(build(MAX_PANES), { kind: 'prompt', target: {} }), null);
});

test('neighbors follow the spiral geometry', () => {
  const l = build(4);
  assert.equal(neighbor(l, 'p1', 'right'), 'p2');
  assert.equal(neighbor(l, 'p2', 'down'), 'p3'); // p3 and p4 tie: the earlier pane wins
  assert.equal(neighbor(l, 'p4', 'right'), 'p3');
  assert.equal(neighbor(l, 'p3', 'left'), 'p4');
  assert.equal(neighbor(l, 'p4', 'left'), 'p1');
  assert.equal(neighbor(l, 'p3', 'up'), 'p2');
  assert.equal(neighbor(l, 'p1', 'left'), null);
});

test('swap and resize', () => {
  let l = build(3);
  l = swapPanes(l, 'p1', 'p3');
  assert.deepEqual(l.panes.map((p) => p.id), ['p3', 'p2', 'p1']);
  l = resizePane(l, 'p3', 0.1);
  assert.equal(l.ratios[0], 0.6);
  l = resizePane(l, 'p1', 0.5); // last pane: grows by shrinking the split before it, clamped
  assert.equal(l.ratios[1], 0.2);
});

test('presets: saved layout round trip, and applied to one project', () => {
  let l = build(3);
  l = { ...l, panes: [{ id: 'a', kind: 'session', target: { project: '/x', sessionId: 's1' } }, { id: 'b', kind: 'tm', target: { project: '/x' } }, { id: 'c', kind: 'prompt', target: {} }], ratios: [0.6, 0.4] };
  const p = presetFromLayout('mine', l);
  assert.deepEqual(p.panes, [{ kind: 'session', project: '/x', sessionId: 's1' }, { kind: 'tm', project: '/x' }]);
  assert.deepEqual(p.ratios, [0.6]);
  const back = layoutFromPreset(p);
  assert.deepEqual(back.panes.map((x) => [x.kind, x.target]), [['session', { project: '/x', sessionId: 's1' }], ['tm', { project: '/x' }]]);
  const other = layoutFromPreset(p, '/y');
  assert.deepEqual(other.panes.map((x) => [x.kind, x.target]), [['sessions', { project: '/y' }], ['tm', { project: '/y' }]]);
});

test('sanitize drops malformed entries', () => {
  const l = sanitizeLayout({ panes: [{ id: 'a', kind: 'tm', target: { project: '/x' } }, { kind: 'tm' }, null], ratios: [5, 0.3], focus: 'zz', zoom: 'a' });
  assert.deepEqual(l, { panes: [{ id: 'a', kind: 'tm', target: { project: '/x' } }], ratios: [], focus: 'a', zoom: 'a' });
  assert.deepEqual(sanitizeLayout(null), emptyLayout());
});

test('promote makes a pane the first (largest) one, the rest keep their order', () => {
  const l = promotePane(build(4), 'p3');
  assert.deepEqual(l.panes.map((p) => p.id), ['p3', 'p1', 'p2', 'p4']);
  assert.equal(l.focus, 'p3');
  assert.deepEqual(promotePane(l, 'p3').panes.map((p) => p.id), ['p3', 'p1', 'p2', 'p4']);
});

test('replace: a pane turning into another kind drops its arg (a shell id), the same kind keeps it', () => {
  const l = addPane(emptyLayout(), { kind: 'session', target: { project: '/p', sessionId: 's1' }, arg: '7' })!;
  const id = l.panes[0].id;
  assert.equal(replacePane(l, id, { target: { project: '/p', sessionId: 's2' } }).panes[0].arg, '7');
  assert.equal(replacePane(l, id, { kind: 'session', target: { project: '/p', sessionId: 's2' } }).panes[0].arg, '7');
  assert.equal('arg' in replacePane(l, id, { kind: 'sessions', target: { project: '/p' } }).panes[0], false);
  assert.equal(replacePane(l, id, { kind: 'fm', target: { project: '/p' }, arg: '/p/src' }).panes[0].arg, '/p/src');
});

test('columns: 1 and 2 take a column each, 3 onwards spiral in the third starting top / bottom', () => {
  let l = emptyLayout();
  for (let i = 0; i < 5; i++) l = addPane(l, { kind: 'prompt', target: {} })!;
  assert.equal(toggleColumns(addPane(addPane(emptyLayout(), { kind: 'prompt', target: {} })!, { kind: 'prompt', target: {} })!), null, 'two panes: no columns');
  const c = toggleColumns(l)!;
  assert.equal(c.mode, 'columns');
  const rects = layoutRects(c);
  const third = 1 / 3;
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;
  assert.ok(near(rects[0].x, 0) && near(rects[0].w, third) && near(rects[0].h, 1));
  assert.ok(near(rects[1].x, third) && near(rects[1].w, third) && near(rects[1].h, 1));
  // Third column: 3 on top (half), 4 at the right of the bottom half, 5 at its left.
  assert.ok(near(rects[2].x, 2 * third) && near(rects[2].y, 0) && near(rects[2].h, 0.5) && near(rects[2].w, third));
  assert.ok(near(rects[3].y, 0.5) && near(rects[3].w, third / 2) && near(rects[3].x, 2 * third + third / 2));
  assert.ok(near(rects[4].y, 0.5) && near(rects[4].x, 2 * third));
  // A new pane goes into the third column too; closing down to 2 falls back to the spiral.
  const six = addPane(c, { kind: 'prompt', target: {} })!;
  assert.ok(layoutRects(six)[5].x >= 2 * third - 1e-9);
  const two = closePane(closePane(closePane(c, c.panes[4].id), c.panes[3].id), c.panes[2].id);
  assert.deepEqual(layoutRects(two), spiralRects(2));
  // Back to the spiral, and the mode survives a save.
  assert.equal(toggleColumns(c)!.mode, undefined);
  assert.equal(sanitizeLayout(JSON.parse(JSON.stringify(c))).mode, 'columns');
  assert.equal(setMode(c, 'spiral').mode, undefined);
});

test('columns: the first two panes resize their column, presets keep the mode', () => {
  let l = emptyLayout();
  for (let i = 0; i < 3; i++) l = addPane(l, { kind: 'prompt', target: {} })!;
  const c = setMode(l, 'columns');
  const wider = resizePane(c, c.panes[0].id, 0.1);
  assert.ok(Math.abs(layoutRects(wider)[0].w - (1 / 3 + 0.1)) < 1e-9);
  const narrow = resizePane(c, c.panes[2].id, 0.1);
  assert.ok(layoutRects(narrow)[2].w > 1 / 3);
  const p = presetFromLayout('three', { ...c, panes: c.panes.map((x) => ({ ...x, kind: 'tm' as const })) });
  assert.equal(p.mode, 'columns');
  assert.equal(layoutFromPreset(p, '/p').mode, 'columns');
});
