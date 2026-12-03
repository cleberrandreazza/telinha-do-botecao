import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AUTO_GATE_MARGIN, AUTO_GATE_MIN, autoGateThreshold, levelFromRms, nextNoiseFloor, thresholdToLevel } from './micLevel.ts';

test('nível em dB: silêncio é 0 e fundo de escala é 1', () => {
  assert.equal(levelFromRms(0), 0);
  assert.equal(levelFromRms(NaN), 0);
  assert.equal(levelFromRms(1), 1);
  assert.ok(Math.abs(levelFromRms(0.01) - 1 / 3) < 1e-9); // -40 dB
  assert.equal(levelFromRms(1e-6), 0);
});

test('limiar manual vira nível 0..1 sem passar dos limites', () => {
  assert.equal(thresholdToLevel(35), 0.35);
  assert.equal(thresholdToLevel(-5), 0);
  assert.equal(thresholdToLevel(140), 1);
});

test('o ruído de fundo desce rápido e não aprende a voz', () => {
  let floor: number | null = null;
  floor = nextNoiseFloor(floor, 0.2);
  assert.equal(floor, 0.2);
  const spoken = nextNoiseFloor(floor, 0.2 + AUTO_GATE_MARGIN + 0.2);
  assert.equal(spoken, 0.2); // voz forte não sobe o piso
  assert.ok(nextNoiseFloor(0.3, 0.1) < 0.3 && nextNoiseFloor(0.3, 0.1) > 0.1);
  assert.ok(nextNoiseFloor(0.2, 0.25) > 0.2); // ruído um pouco maior sobe devagar
});

test('limiar automático respeita o piso mínimo e a margem sobre o ruído', () => {
  assert.equal(autoGateThreshold(null), AUTO_GATE_MIN);
  assert.equal(autoGateThreshold(0.005), AUTO_GATE_MIN);
  assert.ok(Math.abs(autoGateThreshold(0.4) - (0.4 + AUTO_GATE_MARGIN)) < 1e-9);
});
