import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fitInCell, videoPipCells } from './videoPip.ts';

test('pip de video: uma live ocupa o canvas inteiro', () => {
  assert.deepEqual(videoPipCells(1, 1280, 720), [{ x: 0, y: 0, width: 1280, height: 720 }]);
});

test('pip de video: varias lives dividem o canvas em grade', () => {
  const cells = videoPipCells(3, 1280, 720);
  assert.equal(cells.length, 3);
  assert.deepEqual(cells[0], { x: 0, y: 0, width: 640, height: 360 });
  assert.deepEqual(cells[2], { x: 0, y: 360, width: 640, height: 360 });
  assert.deepEqual(videoPipCells(0, 1280, 720), []);
});

test('pip de video: quadro encaixa na celula sem distorcer', () => {
  // Tela 4:3 numa célula 16:9: barras dos lados.
  assert.deepEqual(fitInCell({ x: 0, y: 0, width: 640, height: 360 }, 1024, 768), { x: 80, y: 0, width: 480, height: 360 });
  assert.deepEqual(fitInCell({ x: 0, y: 0, width: 640, height: 360 }, 0, 0), { x: 0, y: 0, width: 640, height: 360 });
});
