import assert from 'node:assert/strict';
import { test } from 'node:test';
import { captionVisualChoices, normalizeCaptionTracks, qualityIsHd, qualityLabel, youtubeQualityBounds } from './youtubeControls.ts';

test('idiomas de legenda repetidos ficam de fora', () => {
  assert.deepEqual(normalizeCaptionTracks([
    { languageCode: 'pt', displayName: 'Português' },
    { languageCode: 'pt', languageName: 'Portuguese' },
    { languageCode: 'en', languageName: 'English' },
    { languageCode: '' },
    null,
  ]), [
    { languageCode: 'pt', label: 'Português' },
    { languageCode: 'en', label: 'English' },
  ]);
});

test('qualidade usa o nome curto que o YouTube oferece', () => {
  assert.equal(qualityLabel('hd1080'), '1080p');
  assert.equal(qualityLabel('hd720'), '720p');
  assert.equal(qualityLabel('custom'), 'custom');
  assert.equal(qualityIsHd('hd720'), true);
  assert.equal(qualityIsHd('hd2160'), true);
  assert.equal(qualityIsHd('large'), false);
  assert.equal(qualityIsHd('default'), false);
});

test('a faixa de qualidade trava o nível pedido e solta no automático', () => {
  const available = ['hd1080', 'hd720', 'large', 'medium', 'small'];
  assert.deepEqual(youtubeQualityBounds('hd720', available), { min: 'hd720', max: 'hd720' });
  assert.deepEqual(youtubeQualityBounds('default', available), { min: 'small', max: 'hd1080' });
  assert.deepEqual(youtubeQualityBounds('inexistente', available), { min: 'small', max: 'hd1080' });
  assert.deepEqual(youtubeQualityBounds('hd1080', []), { min: 'small', max: 'highres' });
});

test('preferências visuais só entram quando o player informa o valor', () => {
  const choices = captionVisualChoices(
    ['fontSize', 'tracklist', 'backgroundOpacity', 'color', 'edgeStyle'],
    (name) => {
      if (name === 'backgroundOpacity') return 0.75;
      if (name === 'color') return '#ffffff';
      if (name === 'edgeStyle') throw new Error('indisponível');
      return null;
    },
  );
  assert.deepEqual(choices.map((choice) => choice.id), ['backgroundOpacity', 'color']);
  assert.equal(choices[0]?.kind, 'range');
  assert.equal(choices[0]?.max, 1);
  assert.equal(choices[1]?.kind, 'color');
});
