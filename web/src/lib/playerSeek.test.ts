import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nextSeekHold, seekPercent } from './playerSeek.ts';

test('durante o arraste a barra não volta para o tempo antigo', () => {
  assert.equal(nextSeekHold(40, 12, true), 40);
  assert.equal(nextSeekHold(40, 40, true), 40);
});

test('depois do clique a trava só cai quando o playhead chega', () => {
  assert.equal(nextSeekHold(40, 12, false), 40);
  assert.equal(nextSeekHold(40, 39.7, false), null);
  assert.equal(nextSeekHold(null, 10, false), null);
});

test('posicao na barra acompanha o tempo e fica entre 0 e 100', () => {
  assert.equal(seekPercent(900, 3600), 25);
  assert.equal(seekPercent(4000, 3600), 100);
  assert.equal(seekPercent(-1, 3600), 0);
  assert.equal(seekPercent(10, 0), 0);
  assert.equal(seekPercent(Number.NaN, 3600), 0);
});
