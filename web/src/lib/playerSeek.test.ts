import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nextSeekHold } from './playerSeek.ts';

test('durante o arraste a barra não volta para o tempo antigo', () => {
  assert.equal(nextSeekHold(40, 12, true), 40);
  assert.equal(nextSeekHold(40, 40, true), 40);
});

test('depois do clique a trava só cai quando o playhead chega', () => {
  assert.equal(nextSeekHold(40, 12, false), 40);
  assert.equal(nextSeekHold(40, 39.7, false), null);
  assert.equal(nextSeekHold(null, 10, false), null);
});
