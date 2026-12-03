import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyPing, formatPing, smoothPing } from './connectionQuality.ts';

test('classifica a latência em barras e tom', () => {
  assert.deepEqual(classifyPing(20), { level: 4, tone: 'good', label: 'Conectado' });
  assert.equal(classifyPing(79).level, 4);
  assert.equal(classifyPing(80).level, 3);
  assert.equal(classifyPing(149).tone, 'good');
  assert.deepEqual(classifyPing(150), { level: 2, tone: 'warn', label: 'Conexão lenta' });
  assert.deepEqual(classifyPing(300), { level: 1, tone: 'bad', label: 'Conexão instável' });
});

test('sem medida mostra "Medindo…" com zero barras', () => {
  for (const v of [null, undefined, NaN, -1]) {
    assert.deepEqual(classifyPing(v), { level: 0, tone: 'idle', label: 'Medindo…' });
  }
});

test('a mediana ignora um pico isolado e valores inválidos', () => {
  assert.equal(smoothPing([]), null);
  assert.equal(smoothPing([NaN]), null);
  assert.equal(smoothPing([40, 42, 900, 41, 39]), 41);
  assert.equal(smoothPing([1, 2, 3, 40, 42, 900, 41, 39]), 41); // só as 5 últimas
});

test('formata o valor em ms', () => {
  assert.equal(formatPing(41.6), '42 ms');
  assert.equal(formatPing(null), '— ms');
});
