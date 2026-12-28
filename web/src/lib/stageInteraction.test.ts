import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  effectiveStageFocus,
  nextStageFocus,
  stageDragAccepted,
  stageGestureMoved,
  stageListDropIndex,
  stageListShift,
  stageKeyboardMove,
} from './stageInteraction.ts';

test('arraste só começa depois de 6 px de movimento', () => {
  assert.equal(stageGestureMoved({ x: 0, y: 0 }, { x: 4, y: 4 }), false);
  assert.equal(stageGestureMoved({ x: 0, y: 0 }, { x: 6, y: 0 }), false);
  assert.equal(stageGestureMoved({ x: 0, y: 0 }, { x: 7, y: 0 }), true);
});

test('arraste aceita mouse e caneta, nunca toque', () => {
  assert.equal(stageDragAccepted('mouse'), true);
  assert.equal(stageDragAccepted('pen'), true);
  assert.equal(stageDragAccepted('touch'), false);
});

test('spotlight destaca a live e apertar nela de novo tira o destaque', () => {
  const ids = ['a', 'b', 'c'];
  assert.equal(nextStageFocus(null, 'b', ids), 'b');
  assert.equal(nextStageFocus('b', 'b', ids), null);
  assert.equal(nextStageFocus('b', 'c', ids), 'c');
});

test('com uma live só não há destaque', () => {
  assert.equal(nextStageFocus(null, 'a', ['a']), null);
});

test('live que não está no palco não ganha destaque', () => {
  assert.equal(nextStageFocus(null, 'z', ['a', 'b']), null);
});

test('destaque cai quando a live sai ou sobra uma só', () => {
  assert.equal(effectiveStageFocus('b', ['a', 'b']), 'b');
  assert.equal(effectiveStageFocus('b', ['a', 'c']), null);
  assert.equal(effectiveStageFocus('a', ['a']), null);
  assert.equal(effectiveStageFocus(null, ['a', 'b']), null);
});

test('Alt+seta move uma posição; sem Alt ou outra tecla não move', () => {
  assert.equal(stageKeyboardMove('ArrowLeft', true), -1);
  assert.equal(stageKeyboardMove('ArrowRight', true), 1);
  assert.equal(stageKeyboardMove('ArrowLeft', false), null);
  assert.equal(stageKeyboardMove('ArrowUp', true), null);
});

test('linha arrastada cai na posição mais próxima, sem sair da lista', () => {
  assert.equal(stageListDropIndex(0, 15, 40, 3), 0);
  assert.equal(stageListDropIndex(0, 25, 40, 3), 1);
  assert.equal(stageListDropIndex(0, 900, 40, 3), 2);
  assert.equal(stageListDropIndex(2, -900, 40, 3), 0);
  assert.equal(stageListDropIndex(1, 50, 0, 3), 1);
});

test('as outras linhas abrem espaço para a arrastada', () => {
  assert.deepEqual([0, 1, 2].map((i) => stageListShift(i, 0, 2)), [0, -1, -1]);
  assert.deepEqual([0, 1, 2].map((i) => stageListShift(i, 2, 1)), [0, 1, 0]);
  assert.deepEqual([0, 1, 2].map((i) => stageListShift(i, 1, 1)), [0, 0, 0]);
});
