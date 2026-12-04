import assert from 'node:assert/strict';
import { test } from 'node:test';
import { estimateServerOffset, expectedPosition, formatClock, planCorrection } from './partyClock.ts';

test('posição esperada avança com o relógio do servidor só enquanto toca', () => {
  const base = { playing: true, position: 10, serverTs: 1_000 };
  assert.equal(expectedPosition(base, 4_000), 13);
  assert.equal(expectedPosition({ ...base, playbackRate: 1.5 }, 4_000), 14.5);
  assert.equal(expectedPosition({ ...base, playing: false }, 4_000), 10);
  assert.equal(expectedPosition(base, 500), 10);
  assert.equal(expectedPosition(base, 100_000, 60), 60);
});

test('estima o deslocamento do relógio com metade do RTT', () => {
  assert.equal(estimateServerOffset(10_000, 9_000, 100), 1_050);
  assert.equal(estimateServerOffset(10_000, 9_000, null), 1_000);
});

test('deriva pequena ajusta velocidade, grande dá seek, ok não mexe', () => {
  assert.deepEqual(planCorrection(0.05, true, 20, 1), { action: 'none' });
  assert.deepEqual(planCorrection(0.5, true, 20, 1), { action: 'rate', rate: 0.95 });
  assert.deepEqual(planCorrection(-0.5, true, 20, 1), { action: 'rate', rate: 1.05 });
  assert.deepEqual(planCorrection(-0.5, true, 20, 1.05), { action: 'none' });
  assert.deepEqual(planCorrection(3, true, 20, 1), { action: 'seek', to: 20 });
  assert.deepEqual(planCorrection(0.05, true, 20, 1.05), { action: 'rate', rate: 1 });
});

test('pausado: só dá seek se a diferença for audível', () => {
  assert.deepEqual(planCorrection(0.1, false, 30, 1), { action: 'none' });
  assert.deepEqual(planCorrection(0.1, false, 30, 1.5, 1.5), { action: 'none' });
  assert.deepEqual(planCorrection(0.5, true, 30, 1.5, 1.5), { action: 'rate', rate: 1.425 });
  assert.deepEqual(planCorrection(0.5, false, 30, 1), { action: 'seek', to: 30 });
});

test('formata o relógio', () => {
  assert.equal(formatClock(65), '1:05');
  assert.equal(formatClock(3725), '1:02:05');
  assert.equal(formatClock(NaN), '0:00');
});
