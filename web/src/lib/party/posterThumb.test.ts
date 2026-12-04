import assert from 'node:assert/strict';
import { test } from 'node:test';
import { posterThumb } from './posterThumb.ts';

test('pôster do TMDB e do MetaHub vira a versão pequena; o resto fica igual', () => {
  assert.equal(posterThumb('https://image.tmdb.org/t/p/original/abc.jpg'), 'https://image.tmdb.org/t/p/w342/abc.jpg');
  assert.equal(posterThumb('https://image.tmdb.org/t/p/w780/abc.jpg'), 'https://image.tmdb.org/t/p/w342/abc.jpg');
  assert.equal(posterThumb('https://images.metahub.space/poster/large/tt0111161/img'), 'https://images.metahub.space/poster/small/tt0111161/img');
  assert.equal(posterThumb('https://images.metahub.space/poster/medium/tt0111161/img'), 'https://images.metahub.space/poster/small/tt0111161/img');
  assert.equal(posterThumb('https://archive.org/services/img/abc'), 'https://archive.org/services/img/abc');
  assert.equal(posterThumb(undefined), undefined);
});
