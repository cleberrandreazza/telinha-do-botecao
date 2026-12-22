import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readVimeoPreview, vimeoFrameAt, type VimeoThumbPreview } from './vimeoStoryboard.ts';

const preview: VimeoThumbPreview = {
  url: 'https://videoapi-sprites.vimeocdn.com/video-sprites/image/abc.0.webp?Signature=x',
  width: 4260,
  height: 2880,
  frameWidth: 426,
  frameHeight: 240,
  columns: 10,
  frames: 120,
};

test('vimeo: quadro do inicio fica no canto da sprite, reduzido para o tooltip', () => {
  const crop = vimeoFrameAt(preview, 0, 600)!;
  assert.equal(crop.sheetUrl, preview.url);
  assert.equal(crop.width, 168);
  assert.equal(crop.height, 95);
  assert.equal(crop.backgroundPosition, '0px 0px');
  assert.equal(crop.backgroundSize, '1680px 1136px');
});

test('vimeo: quadros espalhados pela duracao, linha e coluna certas', () => {
  // 600 s / 120 quadros = 5 s cada. 57 s → quadro 11 → linha 1, coluna 1.
  const crop = vimeoFrameAt(preview, 57, 600);
  assert.equal(crop?.backgroundPosition, '-168px -95px');
  // Fim do vídeo não passa do último quadro (119 → linha 11, coluna 9).
  assert.equal(vimeoFrameAt(preview, 600, 600)?.backgroundPosition, '-1512px -1041px');
});

test('vimeo: sem duracao ou tempo invalido nao mostra quadro', () => {
  assert.equal(vimeoFrameAt(preview, 10, 0), null);
  assert.equal(vimeoFrameAt(preview, -1, 600), null);
});

test('vimeo: resposta do servidor so vale com sprite da CDN do Vimeo', () => {
  assert.deepEqual(readVimeoPreview({ preview }), preview);
  assert.equal(readVimeoPreview({ preview: { ...preview, url: 'https://evil.example/a.webp' } }), null);
  assert.equal(readVimeoPreview({ preview: { ...preview, columns: 0 } }), null);
  assert.equal(readVimeoPreview({ preview: null }), null);
});
