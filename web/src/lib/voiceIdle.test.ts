import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AWAY_IDLE_MS, idleLongEnough } from './voiceIdle.ts';

test('ausente só depois de 10 minutos parado', () => {
  const last = 1_000;
  assert.equal(idleLongEnough(last, last + AWAY_IDLE_MS - 1), false);
  assert.equal(idleLongEnough(last, last + AWAY_IDLE_MS), true);
  assert.equal(idleLongEnough(Number.NaN, last), false);
});
