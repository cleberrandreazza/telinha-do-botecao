import { test } from 'node:test';
import assert from 'node:assert/strict';
import { partyBlockedHere, partyDesktopOnly, pluginSourceDesktopOnly } from './browserSupport.ts';

const hash = 'a'.repeat(40);
const torrent = { kind: 'stream' as const, title: 'Filme', infoHash: hash, fileIdx: 0, url: '', subtitles: [] };

test('torrent sem link direto só toca no app desktop', () => {
  assert.equal(partyDesktopOnly(torrent), true);
  assert.equal(partyBlockedHere(torrent, false), true);
  assert.equal(partyBlockedHere(torrent, true), false);
});

test('fontes que o navegador toca continuam abertas', () => {
  assert.equal(partyBlockedHere({ ...torrent, url: 'https://cdn.exemplo.com/f.mp4' }, false), false);
  assert.equal(partyBlockedHere({ kind: 'url', title: 'x', url: 'https://cdn.exemplo.com/f.mp4' }, false), false);
  assert.equal(partyBlockedHere({ kind: 'youtube', title: 'x', videoId: 'abc' }, false), false);
  assert.equal(partyBlockedHere({ kind: 'file', title: 'x', size: 1, pieceSize: 1, mimeType: 'video/mp4', manifestHash: 'h' }, false), false);
});

test('fonte de addon: só torrent precisa do app, link direto ou YouTube não', () => {
  assert.equal(pluginSourceDesktopOnly({ url: '', infoHash: hash }), true);
  assert.equal(pluginSourceDesktopOnly({ url: 'https://cdn.exemplo.com/f.mp4', infoHash: hash }), false);
  assert.equal(pluginSourceDesktopOnly({ url: '', ytId: 'abc' }), false);
});
