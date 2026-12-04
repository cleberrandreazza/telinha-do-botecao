import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyControl,
  clampPosition,
  createParty,
  publicParties,
  sanitizePartySource,
  withParticipant,
} from './party.mjs';

const HASH = 'a'.repeat(64);

test('aceita link direto http(s) e rejeita outros esquemas', () => {
  assert.deepEqual(sanitizePartySource({ kind: 'url', title: ' Filme ', url: 'https://x.test/a.mp4' }), {
    kind: 'url',
    title: 'Filme',
    url: 'https://x.test/a.mp4',
  });
  assert.equal(sanitizePartySource({ kind: 'url', title: 'x', url: 'file:///etc/passwd' }), null);
  assert.equal(sanitizePartySource({ kind: 'url', title: 'x', url: 'javascript:alert(1)' }), null);
  assert.equal(sanitizePartySource({ kind: 'url', title: 'x', url: 'https://user:secret@x.test/a.mp4' }), null);
  assert.equal(sanitizePartySource({ kind: 'stream', title: 'x', url: 'https://user:secret@cdn.test/a.m3u8' }), null);
  assert.equal(sanitizePartySource({ kind: 'url', title: '', url: 'https://x.test/a.mp4' }), null);
});

test('valida a fonte de arquivo local', () => {
  const ok = { kind: 'file', title: 'a.mp4', size: 5_000_000, pieceSize: 1_048_576, manifestHash: HASH, mimeType: 'video/mp4' };
  assert.equal(sanitizePartySource(ok)?.kind, 'file');
  assert.equal(sanitizePartySource({ ...ok, size: 0 }), null);
  assert.equal(sanitizePartySource({ ...ok, pieceSize: 10 }), null);
  assert.equal(sanitizePartySource({ ...ok, manifestHash: 'zz' }), null);
  assert.equal(sanitizePartySource({ kind: 'magnet', title: 'x' }), null);
});

test('aceita stream com infoHash, fileIdx e legenda vtt', () => {
  const hash = 'ab'.repeat(20);
  const source = sanitizePartySource({
    kind: 'stream',
    title: ' Filme ',
    infoHash: hash.toUpperCase(),
    fileIdx: 2,
    url: 'https://cdn.test/a.mp4',
    subtitles: [
      { lang: 'pt-BR', label: 'Português', url: 'https://cdn.test/a.vtt' },
      { lang: 'en', url: 'https://cdn.test/a.srt' },
      { lang: 'es', url: 'javascript:alert(1)' },
    ],
  });
  assert.equal(source?.kind, 'stream');
  assert.equal(source.infoHash, hash);
  assert.equal(source.fileIdx, 2);
  assert.equal(source.url, 'https://cdn.test/a.mp4');
  assert.deepEqual(source.subtitles, [{ lang: 'pt-BR', label: 'Português', url: 'https://cdn.test/a.vtt' }]);
  assert.equal(sanitizePartySource({ kind: 'stream', title: 'x' }), null);
  assert.equal(sanitizePartySource({ kind: 'stream', title: 'x', infoHash: 'abc', url: 'https://cdn.test/a.mp4' }), null);
  assert.equal(sanitizePartySource({ kind: 'stream', title: 'x', infoHash: hash, fileIdx: -1 }), null);
});

test('play, pause e seek incrementam a sequência e guardam quem mexeu', () => {
  const party = createParty({ partyId: 'pt1', source: { kind: 'url', title: 't', url: 'https://x.test/' }, byId: 'p1', byName: 'Ana', now: 1000 });
  const paused = applyControl(party, { partyId: 'pt1', playing: false, position: 42.5 }, { byId: 'p2', byName: 'Bia', now: 2000 });
  assert.equal(paused.seq, 2);
  assert.equal(paused.playing, false);
  assert.equal(paused.position, 42.5);
  assert.equal(paused.byName, 'Bia');
  assert.equal(applyControl(party, { partyId: 'outra', playing: true, position: 1 }, { byId: 'p2', byName: 'Bia', now: 1 }), null);
  assert.equal(applyControl(party, { partyId: 'pt1', position: 1 }, { byId: 'p2', byName: 'Bia', now: 1 }), null);
});

test('posição é limitada', () => {
  assert.equal(clampPosition(-5), 0);
  assert.equal(clampPosition('abc'), 0);
  assert.equal(clampPosition(1e12), 24 * 60 * 60);
});

test('participantes entram, saem e são filtrados pelos peers vivos', () => {
  let party = createParty({ partyId: 'pt1', source: { kind: 'url', title: 't', url: 'https://x.test/' }, byId: 'p1', byName: 'Ana', now: 1 });
  party = withParticipant(party, 'p2', true);
  party = withParticipant(party, 'p2', true);
  assert.deepEqual(party.participants, ['p1', 'p2']);
  assert.deepEqual(publicParties(new Map([['pt1', party]]), new Set(['p2']))[0].participants, ['p2']);
  party = withParticipant(party, 'p1', false);
  assert.deepEqual(party.participants, ['p2']);
  assert.deepEqual(publicParties(undefined, new Set()), []);
});

