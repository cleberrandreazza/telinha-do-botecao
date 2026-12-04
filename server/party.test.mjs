import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addPartyQueueItem,
  advancePartyQueue,
  applyControl,
  clearPartyQueue,
  clampPosition,
  clampPlaybackRate,
  createParty,
  movePartyQueueItem,
  playPartyQueueItem,
  publicParties,
  removePartyQueueItem,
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
      { lang: 'es', label: 'Español', url: 'https://cdn.test/subtitle?id=123' },
      { lang: 'fr', url: 'https://cdn.test/a.ass' },
      { lang: 'de', url: 'javascript:alert(1)' },
    ],
  });
  assert.equal(source?.kind, 'stream');
  assert.equal(source.infoHash, hash);
  assert.equal(source.fileIdx, 2);
  assert.equal(source.url, 'https://cdn.test/a.mp4');
  assert.deepEqual(source.subtitles, [
    { lang: 'pt-BR', label: 'Português', url: 'https://cdn.test/a.vtt' },
    { lang: 'en', label: 'en', url: 'https://cdn.test/a.srt' },
    { lang: 'es', label: 'Español', url: 'https://cdn.test/subtitle?id=123' },
  ]);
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

test('velocidade da reprodução é compartilhada e limitada a valores suportados', () => {
  const party = createParty({ partyId: 'rate', source: { kind: 'url', title: 't', url: 'https://x.test/' }, byId: 'p1', byName: 'Ana', now: 1000 });
  assert.equal(party.playbackRate, 1);
  const faster = applyControl(party, { partyId: 'rate', playing: true, position: 10, playbackRate: 1.5 }, { byId: 'p1', byName: 'Ana', now: 2000 });
  assert.equal(faster.playbackRate, 1.5);
  assert.equal(applyControl(faster, { partyId: 'rate', playing: true, position: 10, playbackRate: 9 }, { byId: 'p1', byName: 'Ana', now: 3000 }).playbackRate, 1);
  assert.equal(clampPlaybackRate(0.75), 0.75);
  assert.equal(clampPlaybackRate('invalid'), 1);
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


test('aceita somente ID de vídeo válido do YouTube', () => {
  assert.deepEqual(sanitizePartySource({
    kind: 'youtube', title: ' YouTube ', videoId: 'dQw4w9WgXcQ',
  }), {
    kind: 'youtube', title: 'YouTube', videoId: 'dQw4w9WgXcQ',
  });
  assert.equal(sanitizePartySource({ kind: 'youtube', title: 'x', videoId: 'short' }), null);
  assert.equal(sanitizePartySource({ kind: 'youtube', title: 'x', videoId: 'dQw4w9WgXcQ<script>' }), null);
});

test('fila permite adicionar, reordenar, remover e limpar sem alterar o seq do player', () => {
  const party = createParty({
    partyId: 'pt1',
    source: { kind: 'url', title: 'atual', url: 'https://x.test/a.mp4' },
    byId: 'p1',
    byName: 'Ana',
    now: 1000,
  });
  const itemA = { id: 'q1', source: { kind: 'youtube', title: 'A', videoId: 'dQw4w9WgXcQ' }, addedById: 'p2', addedByName: 'Bia', addedAt: 2 };
  const itemB = { id: 'q2', source: { kind: 'stream', title: 'B', infoHash: '', fileIdx: 0, url: 'https://x.test/b.mp4', subtitles: [] }, addedById: 'p3', addedByName: 'Caio', addedAt: 3 };
  let next = addPartyQueueItem(party, itemA);
  next = addPartyQueueItem(next, itemB);
  assert.deepEqual(next.queue.map((item) => item.id), ['q1', 'q2']);
  assert.equal(next.seq, 1);
  assert.equal(next.queueSeq, 2);
  next = movePartyQueueItem(next, 'q2', 0);
  assert.deepEqual(next.queue.map((item) => item.id), ['q2', 'q1']);
  next = removePartyQueueItem(next, 'q2');
  assert.deepEqual(next.queue.map((item) => item.id), ['q1']);
  next = clearPartyQueue(next);
  assert.deepEqual(next.queue, []);
  assert.equal(removePartyQueueItem(next, 'missing'), null);
  assert.equal(movePartyQueueItem(next, 'missing', 0), null);
  assert.equal(clearPartyQueue(next), null);
});

test('tocar em seguida insere no início sem alterar a ordem dos outros itens', () => {
  const party = createParty({
    partyId: 'pt-next',
    source: { kind: 'url', title: 'atual', url: 'https://x.test/a.mp4' },
    byId: 'p1',
    byName: 'Ana',
    now: 1,
  });
  const later = {
    id: 'q-later',
    source: { kind: 'youtube', title: 'depois', videoId: 'dQw4w9WgXcQ' },
    addedById: 'p2',
    addedByName: 'Bia',
    addedAt: 2,
  };
  const next = {
    id: 'q-next',
    source: { kind: 'youtube', title: 'em seguida', videoId: 'dQw4w9WgXcQ' },
    addedById: 'p3',
    addedByName: 'Caio',
    addedAt: 3,
  };
  const first = addPartyQueueItem(party, later);
  const result = addPartyQueueItem(first, next, 'next');
  assert.deepEqual(result.queue.map((item) => item.id), ['q-next', 'q-later']);
  assert.equal(result.seq, 1);
  assert.equal(result.queueSeq, 2);
});

test('avanço da fila troca a fonte uma vez e rejeita eventos repetidos', () => {
  const source = { kind: 'url', title: 'atual', url: 'https://x.test/a.mp4' };
  let party = createParty({ partyId: 'pt1', source, byId: 'p1', byName: 'Ana', now: 1000 });
  party = withParticipant(party, 'p2', true);
  party = addPartyQueueItem(party, {
    id: 'q1',
    source: { kind: 'youtube', title: 'próximo', videoId: 'dQw4w9WgXcQ' },
    addedById: 'p2',
    addedByName: 'Bia',
    addedAt: 2000,
  });
  const next = advancePartyQueue(party, { expectedSeq: 1, position: 98 }, {
    byId: 'p2', byName: 'Bia', now: 3000,
  });
  assert.equal(next.source.kind, 'youtube');
  assert.equal(next.source.videoId, 'dQw4w9WgXcQ');
  assert.equal(next.playing, true);
  assert.equal(next.position, 0);
  assert.equal(next.seq, 2);
  assert.equal(next.queue.length, 0);
  assert.equal(advancePartyQueue(party, { expectedSeq: 2, position: 98 }, {
    byId: 'p2', byName: 'Bia', now: 3000,
  }), null);
});

test('fim sem próximo item pausa a sessão e transfere host quando ele sai', () => {
  let party = createParty({
    partyId: 'pt1',
    source: { kind: 'url', title: 'atual', url: 'https://x.test/a.mp4' },
    byId: 'p1',
    byName: 'Ana',
    now: 1000,
  });
  party = withParticipant(party, 'p2', true);
  party = withParticipant(party, 'p1', false);
  assert.equal(party.hostId, 'p2');
  const stopped = advancePartyQueue(party, { expectedSeq: 1, position: 42 }, {
    byId: 'p2', byName: 'Bia', now: 2000,
  });
  assert.equal(stopped.playing, false);
  assert.equal(stopped.position, 42);
  assert.equal(stopped.seq, 2);
});

test('fila respeita o limite de 50 itens', () => {
  const party = createParty({
    partyId: 'pt-limit',
    source: { kind: 'url', title: 'atual', url: 'https://x.test/a.mp4' },
    byId: 'p1',
    byName: 'Ana',
    now: 1,
  });
  let next = party;
  for (let index = 0; index < 50; index += 1) {
    next = addPartyQueueItem(next, {
      id: `q${index}`,
      source: { kind: 'youtube', title: 'YouTube', videoId: 'dQw4w9WgXcQ' },
      addedById: 'p2',
      addedByName: 'Bia',
      addedAt: index,
    });
    assert.ok(next);
  }
  assert.equal(next.queue.length, 50);
  assert.equal(addPartyQueueItem(next, {
    id: 'q-overflow',
    source: { kind: 'youtube', title: 'YouTube', videoId: 'dQw4w9WgXcQ' },
    addedById: 'p2',
    addedByName: 'Bia',
    addedAt: 51,
  }), null);
});

test('tocar agora escolhe o item, remove da fila e preserva os demais', () => {
  let party = createParty({
    partyId: 'pt-now',
    source: { kind: 'url', title: 'atual', url: 'https://x.test/a.mp4' },
    byId: 'p1',
    byName: 'Ana',
    now: 10,
  });
  party = addPartyQueueItem(party, {
    id: 'q1',
    source: { kind: 'youtube', title: 'primeiro', videoId: 'dQw4w9WgXcQ' },
    addedById: 'p2',
    addedByName: 'Bia',
    addedAt: 11,
  });
  party = addPartyQueueItem(party, {
    id: 'q2',
    source: { kind: 'stream', title: 'segundo', infoHash: '', fileIdx: 0, url: 'https://x.test/b.m3u8', subtitles: [] },
    addedById: 'p2',
    addedByName: 'Bia',
    addedAt: 12,
  });
  const next = playPartyQueueItem(party, { itemId: 'q2', expectedSeq: 1 }, {
    byId: 'p1', byName: 'Ana', now: 20,
  });
  assert.equal(next.source.kind, 'stream');
  assert.equal(next.source.title, 'segundo');
  assert.equal(next.playing, true);
  assert.equal(next.position, 0);
  assert.deepEqual(next.queue.map((item) => item.id), ['q1']);
  assert.equal(next.seq, 2);
  assert.equal(playPartyQueueItem(party, { itemId: 'q2', expectedSeq: 2 }, {
    byId: 'p1', byName: 'Ana', now: 21,
  }), null);
  assert.equal(playPartyQueueItem(party, { itemId: 'q2', expectedSeq: 1 }, {
    byId: 'p2', byName: 'Bia', now: 20,
  }), null);
});
