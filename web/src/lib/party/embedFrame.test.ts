import assert from 'node:assert/strict';
import { test } from 'node:test';
import { embedFrameBox } from './embedFrame.ts';

test('ajustar mostra o video inteiro e deixa as faixas do site fora da area', () => {
  assert.deepEqual(embedFrameBox(1360, 860), { left: 0, top: -80, width: 1360, height: 1020, scaleX: 1, scaleY: 1 });
  // Mais larga que 16:9: o iframe fica com a largura do video, centralizado.
  assert.deepEqual(embedFrameBox(2000, 900), { left: 200, top: -80, width: 1600, height: 1060, scaleX: 1, scaleY: 1 });
  // Video quadrado do Vimeo.
  assert.deepEqual(embedFrameBox(1600, 900, 'contain', 1), { left: 350, top: -80, width: 900, height: 1060, scaleX: 1, scaleY: 1 });
});

test('preencher cobre a area toda sem deformar', () => {
  assert.deepEqual(embedFrameBox(2000, 900, 'cover'), { left: 0, top: -192, width: 2000, height: 1285, scaleX: 1, scaleY: 1 });
  assert.deepEqual(embedFrameBox(800, 900, 'cover'), { left: -400, top: -80, width: 1600, height: 1060, scaleX: 1, scaleY: 1 });
});

test('esticar escala so o eixo que sobra', () => {
  const wide = embedFrameBox(2000, 900, 'fill');
  assert.equal(wide.scaleX, 1.25);
  assert.equal(wide.scaleY, 1);
  assert.equal(embedFrameBox(1600, 1800, 'fill').scaleY, 2);
});

test('area ainda sem tamanho nao quebra', () => {
  assert.deepEqual(embedFrameBox(0, 500), { left: 0, top: 0, width: 0, height: 500, scaleX: 1, scaleY: 1 });
});

test('com legenda ligada a folga some e o pe do iframe fica dentro da area', () => {
  assert.deepEqual(embedFrameBox(1280, 720, 'contain', 16 / 9, 0), { left: 0, top: 0, width: 1280, height: 720, scaleX: 1, scaleY: 1 });
});
