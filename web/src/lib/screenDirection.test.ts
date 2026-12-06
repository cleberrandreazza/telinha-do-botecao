import assert from 'node:assert/strict';
import { test } from 'node:test';
import { screenDirection } from './screenDirection.ts';

test('a primeira tela avança', () => {
  assert.equal(screenDirection(null, 0), 1);
});

test('ir mais fundo avança, inclusive na mesma profundidade', () => {
  assert.equal(screenDirection(0, 1), 1);
  assert.equal(screenDirection(1, 2), 1);
  assert.equal(screenDirection(1, 1), 1);
});

test('voltar ou fechar entra pelo lado oposto', () => {
  assert.equal(screenDirection(2, 1), -1);
  assert.equal(screenDirection(1, 0), -1);
  assert.equal(screenDirection(3, 0), -1);
});
