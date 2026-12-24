import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clampInside, parseWebcamPosition } from './webcamPanel.ts';

test('painel das cameras nunca sai do app', () => {
  const panel = { width: 200, height: 150 };
  const area = { width: 1000, height: 600 };
  assert.deepEqual(clampInside({ x: 300, y: 200 }, panel, area), { x: 300, y: 200 });
  assert.deepEqual(clampInside({ x: -50, y: -9 }, panel, area), { x: 0, y: 0 });
  assert.deepEqual(clampInside({ x: 5000, y: 5000 }, panel, area), { x: 800, y: 450 });
  assert.deepEqual(clampInside({ x: 40, y: 40 }, panel, { width: 100, height: 100 }), { x: 0, y: 0 });
});

test('posicao salva invalida volta ao canto padrao', () => {
  assert.deepEqual(parseWebcamPosition('{"x":10,"y":20}'), { x: 10, y: 20 });
  for (const raw of [null, 'x', '{}', '{"x":"1","y":2}']) assert.equal(parseWebcamPosition(raw), null);
});
