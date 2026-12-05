import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AWAY_IDLE_MS, idleLongEnough } from './voiceIdle.ts';

test('ausente só depois de 10 minutos parado', () => {
  const last = 1_000;
  assert.equal(idleLongEnough(last, last + AWAY_IDLE_MS - 1), false);
  assert.equal(idleLongEnough(last, last + AWAY_IDLE_MS), true);
  assert.equal(idleLongEnough(Number.NaN, last), false);
});

test('mexer em outro programa conta como presença no app desktop', async () => {
  const { shouldGoAway, AWAY_IDLE_MS } = await import('./voiceIdle.ts');
  assert.equal(shouldGoAway({ windowIdleMs: AWAY_IDLE_MS * 2, systemIdleMs: 30_000, busy: false }), false);
  assert.equal(shouldGoAway({ windowIdleMs: AWAY_IDLE_MS * 2, systemIdleMs: AWAY_IDLE_MS, busy: false }), true);
  // No site não há tempo do sistema: vale a janela.
  assert.equal(shouldGoAway({ windowIdleMs: AWAY_IDLE_MS, systemIdleMs: null, busy: false }), true);
  assert.equal(shouldGoAway({ windowIdleMs: 1000, systemIdleMs: null, busy: false }), false);
});

test('assistindo, transmitindo, falando ou na watch party ninguém fica ausente', async () => {
  const { shouldGoAway, AWAY_IDLE_MS } = await import('./voiceIdle.ts');
  assert.equal(shouldGoAway({ windowIdleMs: AWAY_IDLE_MS * 5, systemIdleMs: AWAY_IDLE_MS * 5, busy: true }), false);
});
