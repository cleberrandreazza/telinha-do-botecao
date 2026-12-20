import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  bindPartyCatalog,
  partyCatalog,
  partySourceKey,
  rememberQueuedCatalog,
  stagePartyCatalog,
  syncPartyCatalog,
  type PartyCatalogContext,
} from './partyCatalog.ts';

function context(id: string): PartyCatalogContext {
  return {
    plugin: { id: 'addon' } as PartyCatalogContext['plugin'],
    item: { id, title: id } as PartyCatalogContext['item'],
    shape: null,
    episodeId: null,
  };
}

const torrentA = { kind: 'stream', title: 'A', infoHash: 'a'.repeat(40), fileIdx: 0, url: '' };
const torrentB = { kind: 'stream', title: 'B', infoHash: 'B'.repeat(40), fileIdx: 2, url: '' };
const clip = { kind: 'youtube', title: 'Clipe', videoId: 'dQw4w9WgXcQ' };

test('chave da fonte junta o que o addon manda com o que volta do servidor', () => {
  assert.equal(partySourceKey({ infoHash: 'B'.repeat(40), fileIdx: 2 }), partySourceKey(torrentB));
  assert.equal(partySourceKey({ infoHash: 'a'.repeat(40) }), partySourceKey(torrentA));
  assert.equal(partySourceKey({ url: 'https://cdn.test/a.m3u8', infoHash: '' }), partySourceKey({ kind: 'stream', url: 'https://cdn.test/a.m3u8' }));
  assert.equal(partySourceKey({ ytId: 'dQw4w9WgXcQ', url: '' }), partySourceKey(clip));
  assert.equal(partySourceKey({ url: '' }), '');
});

test('item da fila que entra troca a ficha da sessao pela dele', () => {
  stagePartyCatalog(context('filme-a'));
  bindPartyCatalog('pt-fila');
  syncPartyCatalog('pt-fila', null, torrentA);
  assert.equal(partyCatalog('pt-fila')?.item.id, 'filme-a');

  rememberQueuedCatalog('pt-fila', { infoHash: 'B'.repeat(40), fileIdx: 2 }, context('filme-b'));
  syncPartyCatalog('pt-fila', 'q1', torrentB);
  assert.equal(partyCatalog('pt-fila')?.item.id, 'filme-b');
  // A mesma leitura de novo (outro render) não muda nada.
  syncPartyCatalog('pt-fila', 'q1', torrentB);
  assert.equal(partyCatalog('pt-fila')?.item.id, 'filme-b');
});

test('item da fila sem ficha conhecida limpa a ficha do filme anterior', () => {
  stagePartyCatalog(context('serie-a'));
  bindPartyCatalog('pt-limpa');
  syncPartyCatalog('pt-limpa', null, torrentA);
  syncPartyCatalog('pt-limpa', 'q7', clip);
  assert.equal(partyCatalog('pt-limpa'), null);
});

test('troca de fonte fora da fila mantem a ficha (episodio da mesma serie)', () => {
  stagePartyCatalog(context('serie-c'));
  bindPartyCatalog('pt-troca');
  syncPartyCatalog('pt-troca', null, torrentA);
  syncPartyCatalog('pt-troca', null, torrentB);
  assert.equal(partyCatalog('pt-troca')?.item.id, 'serie-c');
});
