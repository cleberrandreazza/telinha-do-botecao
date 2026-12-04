import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isYouTubeUrl, parseYouTubeVideoId, youtubePartySource } from './youtube.ts';

const ID = 'dQw4w9WgXcQ';

test('parseYouTubeVideoId aceita formatos conhecidos de vídeo', () => {
  for (const url of [
    `https://www.youtube.com/watch?v=${ID}`,
    `https://youtube.com/watch?feature=share&v=${ID}`,
    `https://youtu.be/${ID}?si=abc`,
    `https://m.youtube.com/shorts/${ID}`,
    `https://youtube.com/live/${ID}`,
    `https://www.youtube-nocookie.com/embed/${ID}`,
  ]) {
    assert.equal(parseYouTubeVideoId(url), ID, url);
  }
});

test('parseYouTubeVideoId recusa playlists, IDs inválidos e domínios falsos', () => {
  for (const url of [
    'https://youtube.com/playlist?list=PL123',
    `https://youtube.com/watch?v=${ID}x`,
    `https://youtube.com.evil.test/watch?v=${ID}`,
    'javascript:alert(1)',
    'https://youtu.be/',
    `https://vimeo.com/${ID}`,
  ]) {
    assert.equal(parseYouTubeVideoId(url), null, url);
  }
});

test('identifica domínio YouTube mesmo quando o link é playlist', () => {
  assert.equal(isYouTubeUrl('https://www.youtube.com/playlist?list=PL123'), true);
  assert.equal(isYouTubeUrl('https://example.com/video'), false);
});

test('cria fonte limpa sem guardar o link inteiro', () => {
  assert.deepEqual(youtubePartySource(`https://youtu.be/${ID}?si=secret`, ' Trailer '), {
    kind: 'youtube',
    title: 'Trailer',
    videoId: ID,
  });
});
