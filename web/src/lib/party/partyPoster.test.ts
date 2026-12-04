import assert from 'node:assert/strict';
import { test } from 'node:test';
import { partyEventTitle, partyPosterForSource } from './partyPoster.ts';
import { YOUTUBE_UNTITLED } from './youtube.ts';

test('nome do evento aparece no lugar do título do vídeo', () => {
  assert.equal(partyEventTitle({ name: ' Noite ', source: { title: 'filme.mp4' } }), 'Noite');
  assert.equal(partyEventTitle({ name: '   ', source: { title: 'filme.mp4' } }), 'filme.mp4');
  assert.equal(partyEventTitle({ source: { title: 'filme.mp4' } }), 'filme.mp4');
  assert.equal(partyEventTitle({
    source: { kind: 'youtube', title: 'YouTube · dQw4w9WgXcQ', videoId: 'dQw4w9WgXcQ' },
  }), YOUTUBE_UNTITLED);
  assert.equal(partyEventTitle({
    name: 'Sexta',
    source: { kind: 'youtube', title: 'YouTube · dQw4w9WgXcQ', videoId: 'dQw4w9WgXcQ' },
  }), 'Sexta');
});

test('thumb automática de YouTube usa o quadro público do vídeo', () => {
  assert.equal(
    partyPosterForSource({ kind: 'youtube', title: 'Trailer', videoId: 'dQw4w9WgXcQ' }),
    'https://i.ytimg.com/vi/dQw4w9WgXcQ/hq720.jpg',
  );
  assert.equal(partyPosterForSource({ kind: 'url', title: 'a', url: 'https://x.test/a.mp4' }), '');
});
