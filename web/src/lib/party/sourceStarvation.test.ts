import assert from 'node:assert/strict';
import { test } from 'node:test';
import { StarvationMeter, averageMbps, heavySourceNotice, mibpsToMbps } from './sourceStarvation.ts';

function watch(meter: StarvationMeter, from: number, seconds: number, buffering: (second: number) => boolean, playing = true): number {
  for (let at = 0; at < seconds * 2; at += 1) meter.add(from + at * 500, playing, buffering(at / 2));
  return from + seconds * 1000;
}

test('internet mais lenta que o arquivo: carregando na maior parte do tempo', () => {
  const meter = new StarvationMeter();
  watch(meter, 0, 60, (second) => second % 30 >= 9);
  assert.equal(meter.starved, true);
});

test('comeco do video, salto isolado e sala pausada nao contam', () => {
  const meter = new StarvationMeter();
  const later = watch(meter, 0, 15, () => true);
  assert.equal(meter.starved, false);
  watch(meter, later, 60, (second) => second < 10);
  assert.equal(meter.starved, false);
  meter.reset();
  watch(meter, 200_000, 120, () => true, false);
  assert.equal(meter.starved, false);
});

test('aviso com o arquivo de 141 GB do teste de 24/12/2026', () => {
  const need = averageMbps(141_689_763_896, 6_442);
  assert.equal(Math.round(need ?? 0), 176);
  assert.equal(heavySourceNotice(need, mibpsToMbps(6)), 'Este arquivo pede 176 Mbps e estão chegando 50 Mbps. Escolham uma fonte menor para ficar em sincronia.');
  assert.equal(heavySourceNotice(need, 200), null);
  assert.equal(heavySourceNotice(averageMbps(0, 6_442), 10), null);
});
