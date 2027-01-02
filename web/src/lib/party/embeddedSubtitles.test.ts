import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  embeddedSubtitleTracks, embeddedSubtitleUrl, embeddedTrackNumber, isEmbeddedSubtitleUrl, mergeEmbeddedCues,
  nextEmbeddedRequest, displayText, followChosen, isPartialOption,
} from './embeddedSubtitles.ts';
import type { EmbeddedSubtitleTrack } from './subtitleTranslation.ts';

function track(over: Partial<EmbeddedSubtitleTrack>): EmbeddedSubtitleTrack {
  return { number: 3, lang: 'por', name: '', codec: 'S_TEXT/UTF8', text: true, forced: false, hearing_impaired: false, indexed: 10, ...over };
}

test('só faixas de texto entram no menu, com url interna e detalhe', () => {
  const list = embeddedSubtitleTracks([
    track({ number: 2, lang: 'eng', name: 'English', codec: 'S_TEXT/UTF8' }),
    track({ number: 3, lang: 'por', name: '', codec: 'S_TEXT/ASS' }),
    track({ number: 4, lang: 'por', name: 'PGS', codec: 'S_HDMV/PGS', text: false }),
  ]);
  assert.equal(list.length, 2);
  assert.equal(list[0]!.url, 'mkv-sub:2');
  assert.equal(list[0]!.embedded, 'Faixa 2 · SRT · English');
  assert.equal(list[1]!.url, 'mkv-sub:3');
  assert.equal(list[1]!.embedded, 'Faixa 3 · ASS');
  assert.equal(list[1]!.label, 'por');
});

test('url interna reconhece a faixa e não confunde com as baixadas', () => {
  assert.equal(embeddedSubtitleUrl(7), 'mkv-sub:7');
  assert.equal(isEmbeddedSubtitleUrl('mkv-sub:7'), true);
  assert.equal(isEmbeddedSubtitleUrl('https://exemplo/legenda.srt'), false);
  assert.equal(embeddedTrackNumber('mkv-sub:7'), 7);
  assert.equal(embeddedTrackNumber('mkv-sub:x'), null);
  assert.equal(embeddedTrackNumber('https://exemplo/legenda.srt'), null);
});

test('próximo trecho lê 60 s à frente e para na borda do filme', () => {
  assert.deepEqual(nextEmbeddedRequest([], 10, 400), [10, 70]);
  assert.deepEqual(nextEmbeddedRequest([], 370, 400), [370, 400]);
  assert.deepEqual(nextEmbeddedRequest([[0, 70]], 10, 400), [70, 130]);
  assert.equal(nextEmbeddedRequest([[0, 130]], 10, 400), null);
  assert.equal(nextEmbeddedRequest([[0, 400]], 350, 400), null);
  assert.equal(nextEmbeddedRequest([], 10, 0), null);
});

test('trecho já coberto no meio não é pedido de novo', () => {
  assert.deepEqual(nextEmbeddedRequest([[0, 120]], 100, 400), [120, 180]);
  assert.deepEqual(nextEmbeddedRequest([[0, 40]], 100, 400), [100, 160]);
});

test('falas juntadas sem repetir e em ordem', () => {
  const a = { start: 5, end: 7, text: 'segunda' };
  const b = { start: 1, end: 2, text: 'primeira' };
  const merged = mergeEmbeddedCues([b], [a, { ...b }, { start: 1, end: 2, text: 'outra' }, { start: 9, end: 10, text: '  ' }]);
  assert.deepEqual(merged, [b, { start: 1, end: 2, text: 'outra' }, a]);
});

test('legenda forçada fica por último e não conta como legenda do filme', () => {
  const list = embeddedSubtitleTracks([track({ number: 2, lang: 'pt-BR', forced: true }), track({ number: 3, lang: 'pt-BR' })]);
  assert.deepEqual(list.map((item) => [item.url, isPartialOption(item)]), [['mkv-sub:3', false], ['mkv-sub:2', true]]);
});

test('a escolhida continua a mesma quando as do arquivo entram na frente', () => {
  const options = [{ url: 'mkv-sub:2' }, { url: 'a' }, { url: 'b' }];
  assert.equal(followChosen(0, 'a', options), 1);
  assert.equal(followChosen(1, 'a', options), 1);
  assert.equal(followChosen(-1, null, options), -1);
  assert.equal(followChosen(0, 'sumiu', options), 0);
});

test('comandos de ASS não aparecem na tela', () => {
  assert.equal(displayText('{\\an8}Oi\\Ntudo bem?\n\n- <i>Sim</i>'), 'Oi\ntudo bem?\n- <i>Sim</i>');
});

test('faixa por com Brasil no nome é pt-BR', () => {
  const list = embeddedSubtitleTracks([track({ name: 'Português (Brasil)' }), track({ number: 4 })]);
  assert.deepEqual(list.map((item) => item.lang), ['pob', 'por']);
});
