import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatWarning } from './partyFormats.ts';

test('avisa de formatos que o WebView2 costuma recusar', () => {
  assert.ok(/\.mkv/.test(formatWarning('filme.mkv') ?? ''));
  assert.ok(/HEVC/.test(formatWarning('Filme.2020.1080p.x265.mp4') ?? ''));
});

test('não avisa de MP4 e WebM comuns', () => {
  assert.equal(formatWarning('filme.mp4'), null);
  assert.equal(formatWarning('filme.webm'), null);
  assert.equal(formatWarning('sem-extensao'), null);
});
