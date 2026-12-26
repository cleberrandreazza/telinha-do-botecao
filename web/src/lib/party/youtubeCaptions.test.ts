import assert from 'node:assert/strict';
import { test } from 'node:test';
import { captionPreference, parseCaption, wantedCaption, youtubeCaptionOf, youtubeSubtitles } from './youtubeCaptions.ts';

const items = youtubeSubtitles('dQw4w9WgXcQ', [
  { key: 'en', label: 'English', auto: false },
  { key: 'pt-BR', label: 'Portuguese (Brazil)', auto: false },
  { key: 'ja', label: 'Japanese', auto: true },
]);

test('lista com o idioma no código do app', () => {
  assert.deepEqual(items.map((item) => item.lang), ['en', 'pob', 'ja']);
  assert.deepEqual(youtubeCaptionOf(items[1]!.url), { videoId: 'dQw4w9WgXcQ', key: 'pt-BR' });
  assert.equal(youtubeCaptionOf('telinha-torrent:3'), null);
});

test('preferência guardada: desligada, português ou outra do vídeo', () => {
  assert.equal(wantedCaption('', items), 'off');
  assert.equal(wantedCaption('pt', items), 'auto');
  assert.equal(wantedCaption('en-US', items), items[0]);
  assert.equal(wantedCaption('fr', items), 'off');
  assert.equal(captionPreference(items[2]!.url, false), 'ja');
  assert.equal(captionPreference(undefined, false), '');
  assert.equal(captionPreference('qualquer', true), 'pt-BR');
});

test('json3: junta os pedaços, ignora a rolagem e não sobrepõe falas', () => {
  const source = JSON.stringify({ events: [
    { tStartMs: 0, dDurationMs: 9000 },
    { tStartMs: 1000, dDurationMs: 4000, segs: [{ utf8: 'uma' }, { utf8: ' fala' }] },
    { tStartMs: 2500, dDurationMs: 1000, aAppend: 1, segs: [{ utf8: '\n' }] },
    { tStartMs: 3000, dDurationMs: 2000, segs: [{ utf8: 'outra' }] },
  ] });
  assert.deepEqual(parseCaption(source), [
    { start: 1, end: 3, text: 'uma fala' },
    { start: 3, end: 5, text: 'outra' },
  ]);
  assert.deepEqual(parseCaption('{quebrado'), []);
  assert.equal(parseCaption('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\noi\n').length, 1);
});
