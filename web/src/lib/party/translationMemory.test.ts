import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RAISE_MS, raiseAt, subtitleRaise } from './subtitleRaise.ts';
import { createTranslationMemory, translationDone } from './translationMemory.ts';

test('guarda a tradução e solta a mais antiga quando enche', () => {
  const memory = createTranslationMemory(2);
  memory.set('one', 'um');
  memory.set('two', 'dois');
  memory.set('three', 'três');
  assert.equal(memory.has('one'), false);
  assert.equal(memory.get('three'), 'três');
  assert.equal(memory.get('nada'), '');
});

test('só termina com o vídeo inteiro recebido e sem trecho pendente', () => {
  assert.equal(translationDone(null, 100, 100), true);
  assert.equal(translationDone([0, 10], 100, 100), false);
  assert.equal(translationDone(null, 60, 100), false);
  assert.equal(translationDone(null, 0, 0), false);
});

test('a legenda sobe a altura dos controles, com teto', () => {
  assert.equal(subtitleRaise(100, 1000), 10);
  assert.equal(subtitleRaise(0, 1000), 0);
  assert.equal(subtitleRaise(900, 1000), 40);
  assert.equal(subtitleRaise(50, 0), 0);
});

test('a legenda desliza sem voltar e para no lugar certo', () => {
  const path = [0, 40, 80, 160, 240, RAISE_MS].map((ms) => raiseAt(0, 10, ms));
  assert.equal(path[0], 0);
  assert.equal(path[path.length - 1], 10);
  for (let i = 1; i < path.length; i += 1) assert.ok(path[i]! > path[i - 1]!);
  assert.equal(raiseAt(6, 0, RAISE_MS + 50), 0);
});
