import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aliasProblem, parseCommand } from '../web/src/lib/term/command.ts';
import { complete, pushHistory } from '../web/src/lib/term/complete.ts';

test('project commands: list, open, last, tools, presets', () => {
  assert.deepEqual(parseCommand('fr'), { kind: 'project', alias: 'fr', action: { type: 'list' } });
  assert.deepEqual(parseCommand('  FR  2 '), { kind: 'project', alias: 'fr', action: { type: 'open', index: 2 } });
  assert.deepEqual(parseCommand('fr last'), { kind: 'project', alias: 'fr', action: { type: 'last' } });
  for (const tool of ['tm', 'fm', 'git', 'run', 'bl'] as const) {
    assert.deepEqual(parseCommand(`fr ${tool}`), { kind: 'project', alias: 'fr', action: { type: 'tool', tool } });
  }
  assert.deepEqual(parseCommand('fr dev'), { kind: 'project', alias: 'fr', action: { type: 'preset', name: 'dev' } });
});

test('new: agent and worktree flags in any order, then the message as typed', () => {
  assert.deepEqual(parseCommand('fr new'), { kind: 'project', alias: 'fr', action: { type: 'new' } });
  assert.deepEqual(parseCommand('fr new cx'), { kind: 'project', alias: 'fr', action: { type: 'new', agent: 'codex' } });
  assert.deepEqual(parseCommand('fr new -w cl 로그인  버그 고쳐'), { kind: 'project', alias: 'fr', action: { type: 'new', agent: 'claude', worktree: true, text: '로그인  버그 고쳐' } });
  // Only the first agent word is a flag; a second one is part of the message.
  assert.deepEqual(parseCommand('fr new cx codex 리뷰'), { kind: 'project', alias: 'fr', action: { type: 'new', agent: 'codex', text: 'codex 리뷰' } });
});

test('remote host prefix', () => {
  assert.deepEqual(parseCommand('home:fr new'), { kind: 'project', host: 'home', alias: 'fr', action: { type: 'new' } });
});

test('top-level commands and their usage errors', () => {
  assert.deepEqual(parseCommand(''), { kind: 'none' });
  assert.deepEqual(parseCommand('help'), { kind: 'help' });
  assert.deepEqual(parseCommand('ps'), { kind: 'ps' });
  assert.deepEqual(parseCommand('main'), { kind: 'main' });
  assert.deepEqual(parseCommand('zoom'), { kind: 'zoom' });
  assert.deepEqual(parseCommand('save Dev'), { kind: 'save', name: 'dev' });
  assert.deepEqual(parseCommand('save'), { kind: 'error', code: 'usage.save' });
  assert.deepEqual(parseCommand('all 테스트 돌려줘'), { kind: 'all', text: '테스트 돌려줘' });
  assert.deepEqual(parseCommand('font 15'), { kind: 'font', size: 15 });
  assert.deepEqual(parseCommand('font +'), { kind: 'font', size: '+' });
  assert.deepEqual(parseCommand('font 99'), { kind: 'error', code: 'usage.font' });
  assert.deepEqual(parseCommand('/로그인 버그'), { kind: 'search', query: '로그인 버그' });
  assert.deepEqual(parseCommand('> 2'), { kind: 'send', pane: 2 });
  assert.deepEqual(parseCommand('>0'), { kind: 'error', code: 'usage.send' });
  assert.equal(parseCommand('f').kind, 'error');
  assert.equal(parseCommand('프론트').kind, 'error');
});

test('alias rules: lowercase letters, 2+, not reserved, not taken by another favorite', () => {
  const favs = [{ path: '/a', alias: 'fr' }, { path: '/b' }];
  assert.equal(aliasProblem('bo', favs, '/b'), null);
  assert.equal(aliasProblem('fr', favs, '/a'), null);
  assert.equal(aliasProblem('fr', favs, '/b'), 'taken');
  assert.equal(aliasProblem('f', favs), 'format');
  assert.equal(aliasProblem('fr2', favs), 'format');
  assert.equal(aliasProblem('ps', favs), 'reserved');
  assert.equal(aliasProblem('new', favs), 'reserved');
});

test('tab completion', () => {
  const ctx = { aliases: ['fr', 'fa', 'bo'], presets: ['dev', 'mine'], themes: ['green', 'amber'], hosts: ['home'], remoteAliases: ['fr'] };
  assert.deepEqual(complete('b', ctx), { value: 'bo ', candidates: [] });
  assert.deepEqual(complete('f', ctx), { value: 'f', candidates: ['fa', 'font', 'fr'] });
  assert.deepEqual(complete('m', ctx), { value: 'main ', candidates: [] });
  assert.deepEqual(complete('fr g', ctx), { value: 'fr git ', candidates: [] });
  assert.deepEqual(complete('fr new ', ctx), { value: 'fr new ', candidates: ['-w', 'cl', 'cx'] });
  assert.deepEqual(complete('load m', ctx), { value: 'load mine ', candidates: [] });
  assert.deepEqual(complete('ho', ctx), { value: 'home:', candidates: [] });
  assert.deepEqual(complete('home:f', ctx), { value: 'home:fr ', candidates: [] });
  assert.deepEqual(complete('zz', ctx), { value: 'zz', candidates: [] });
});

test('history keeps order and drops adjacent repeats', () => {
  assert.deepEqual(pushHistory(['a', 'b'], 'b'), ['a', 'b']);
  assert.deepEqual(pushHistory(['a', 'b'], ' a '), ['a', 'b', 'a']);
  assert.deepEqual(pushHistory(['a'], '  '), ['a']);
  assert.equal(pushHistory(Array.from({ length: 5 }, (_, i) => String(i)), 'x', 3).length, 3);
});
