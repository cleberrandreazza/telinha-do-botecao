import assert from 'node:assert/strict';
import { test } from 'node:test';
import { captionTrackFor, captionTrackOption, captionVisualChoices, normalizeCaptionTracks, qualityIsHd, qualityLabel, qualityMenuLevels, youtubeMenuCurrent, youtubeQualityChoice, youtubeRenderHeight, withPortugueseCaption } from './youtubeControls.ts';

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

test('legenda automatica entra pela faixa atual quando a lista vem vazia', () => {
  const asr = { languageCode: 'en', displayName: 'English (auto-generated)', kind: 'asr' };
  assert.deepEqual(normalizeCaptionTracks([], asr), [{ languageCode: 'en', label: 'Legenda automática' }]);
  assert.deepEqual(normalizeCaptionTracks([{ languageCode: 'en', displayName: 'English' }], asr), [{ languageCode: 'en', label: 'English' }]);
  assert.deepEqual(normalizeCaptionTracks(undefined, {}), []);
});

test('sem portugues no video, a traducao do YouTube entra na lista', () => {
  const english = { languageCode: 'en', label: 'English' };
  const languages = [{ languageCode: 'fr' }, { languageCode: 'pt' }];
  const tracks = withPortugueseCaption([english], languages);
  assert.deepEqual(tracks.map((track) => track.languageCode), ['pt-BR', 'en']);
  assert.deepEqual(captionTrackOption(tracks[0]), { languageCode: 'en', translationLanguage: { languageCode: 'pt', languageName: 'Portuguese' } });
  assert.deepEqual(captionTrackOption(tracks[1]), { languageCode: 'en' });
  assert.deepEqual(captionTrackOption(undefined), {});
  assert.deepEqual(withPortugueseCaption([english], []), [english]);
  assert.deepEqual(withPortugueseCaption([], languages), []);
  const native = [{ languageCode: 'pt-PT', label: 'Português' }];
  assert.deepEqual(withPortugueseCaption(native, languages), native);
});

test('preferencia por portugues vale para qualquer portugues do video', () => {
  const native = [{ languageCode: 'en', label: 'English' }, { languageCode: 'pt', label: 'Português' }];
  assert.equal(captionTrackFor(native, 'pt-BR')?.languageCode, 'pt');
  assert.equal(captionTrackFor(native, 'en')?.languageCode, 'en');
  assert.equal(captionTrackFor(native, 'fr'), undefined);
  assert.equal(captionTrackFor(native, ''), undefined);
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

test('o menu so oferece o que o YouTube embutido entrega', () => {
  assert.deepEqual(qualityMenuLevels(['hd2160', 'hd1440', 'hd1080', 'hd720', 'large', 'medium', 'small', 'tiny', 'auto']), ['hd1080', 'hd720', 'large']);
  assert.deepEqual(qualityMenuLevels(['medium', 'small', 'tiny', 'auto']), ['medium']);
});

test('video sem 480p oferece 360p no lugar', () => {
  const menu = qualityMenuLevels(['hd1080', 'hd720', 'medium', 'tiny', 'auto']);
  assert.deepEqual(menu, ['hd1080', 'hd720', 'medium']);
  assert.equal(youtubeMenuCurrent('large', menu), 'medium');
  assert.equal(youtubeMenuCurrent('hd720', menu), 'hd720');
  assert.equal(youtubeMenuCurrent('default', menu), 'default');
  assert.equal(youtubeRenderHeight('medium'), 360);
});

test('escolha antiga salva vira o nivel mais perto que existe', () => {
  assert.equal(youtubeQualityChoice('small'), 'large');
  assert.equal(youtubeQualityChoice('hd2160'), 'hd1080');
  assert.equal(youtubeQualityChoice('hd720'), 'hd720');
  assert.equal(youtubeQualityChoice(''), 'default');
  assert.equal(youtubeQualityChoice('auto'), 'default');
});

test('a qualidade escolhida vira a altura em que o iframe desenha', () => {
  assert.equal(youtubeRenderHeight('large'), 360);
  assert.equal(youtubeRenderHeight('hd720'), 720);
  assert.equal(youtubeRenderHeight('hd1080'), 1080);
  assert.equal(youtubeRenderHeight('default'), 0);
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
