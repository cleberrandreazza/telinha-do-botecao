import test from 'node:test';
import assert from 'node:assert/strict';
import {
  partyInviteTargets,
  canInviteToParty,
  partyJoinAnnounces,
  addPartyQueueItem,
  advancePartyQueue,
  finishPartyPlayback,
  applyControl,
  assignPartyAdmins,
  applyPartyKick,
  canKickPartyViewer,
  canSteerParty,
  canStartPartyPlayback,
  partyKickWaitMs,
  prunePartyKicks,
  publicParties,
  readPartyKick,
  sanitizePartyAdmins,
  isYouTubeLiveStyleUrl,
  viewerControl,
  clearPartyQueue,
  clampPosition,
  clampPlaybackRate,
  canManagePartyQueue,
  canEditPartyQueue,
  canEndParty,
  applyPartyAccess,
  claimPartyCreators,
  claimPartyAdmin,
  createParty,
  peerOwnsParty,
  movePartyQueueItem,
  playPartyQueueItem,
  removePartyQueueItem,
  replacePartySource,
  sanitizePartyAudience,
  sanitizePartyName,
  sanitizePartyPoster,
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
  assert.equal(sanitizePartySource({ kind: 'url', title: 'x', url: 'https://x.com/i/grok?conversation=5faf962c-3ce1-4f39-82a0-23d625d808aa' }), null);
  assert.equal(sanitizePartySource({ kind: 'url', title: 'x', url: 'https://example.com' }), null);
  assert.equal(sanitizePartySource({ kind: 'url', title: 'WebM', url: 'https://cdn.test/a.webm' })?.url, 'https://cdn.test/a.webm');
  assert.equal(sanitizePartySource({ kind: 'url', title: 'HLS', url: 'https://cdn.test/a.m3u8' })?.url, 'https://cdn.test/a.m3u8');
  assert.equal(sanitizePartySource({ kind: 'stream', title: 'x', url: 'https://x.com/i/grok', infoHash: '', fileIdx: 0 }), null);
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
  assert.equal(party.playing, false);
  assert.equal(party.position, 0);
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


test('nome e thumb da sessão ficam só com texto e imagem seguros', () => {
  assert.equal(sanitizePartyName('  Noite de terror  '), 'Noite de terror');
  assert.equal(sanitizePartyName(''), '');
  const thumb = 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg';
  assert.equal(sanitizePartyPoster(thumb), thumb);
  assert.equal(sanitizePartyPoster('data:image/jpeg;base64,/9j/4AAQSkZJRg=='), 'data:image/jpeg;base64,/9j/4AAQSkZJRg==');
  assert.equal(sanitizePartyPoster('data:image/svg+xml;base64,PHN2Zy8+'), '');
  assert.equal(sanitizePartyPoster('javascript:alert(1)'), '');
  const named = createParty({
    partyId: 'pt1',
    source: { kind: 'url', title: 'filme.mp4', url: 'https://x.test/a.mp4' },
    byId: 'p1',
    byName: 'Ana',
    now: 1,
    name: 'Noite',
    poster: thumb,
    background: 'https://image.tmdb.org/t/p/w1280/wide.jpg',
    voiceChannel: false,
  });
  assert.equal(named.name, 'Noite');
  assert.equal(named.poster, thumb);
  assert.equal(named.background, 'https://image.tmdb.org/t/p/w1280/wide.jpg');
  assert.equal(named.createdById, 'p1');
  const kept = createParty({
    partyId: 'pt3',
    source: { kind: 'url', title: 'filme.mp4', url: 'https://x.test/a.mp4' },
    byId: 'p1',
    byName: 'Ana',
    now: 1,
    createdByClientId: 'ana-browser',
  });
  assert.equal(peerOwnsParty(kept, { id: 'p9', clientId: 'bia' }), false);
  assert.equal(peerOwnsParty(kept, { id: 'p2', clientId: 'ana-browser' }), true);
  assert.equal(kept.createdById, 'p2');
  const room = { parties: new Map([[kept.partyId, kept]]) };
  claimPartyCreators(room, { id: 'p3', clientId: 'ana-browser' });
  assert.equal(kept.createdById, 'p3');
  assert.equal(named.voiceChannel, false);
  const opened = createParty({
    partyId: 'pt2',
    source: { kind: 'url', title: 'filme.mp4', url: 'https://x.test/a.mp4' },
    byId: 'p1',
    byName: 'Ana',
    now: 1,
  });
  assert.equal(opened.name, undefined);
  assert.equal(opened.voiceChannel, true);
  assert.equal(opened.audience, 'room');
  assert.equal(sanitizePartyAudience('channel'), 'channel');
  assert.equal(sanitizePartyAudience('sala'), 'room');
  const hidden = createParty({
    partyId: 'pt3',
    source: { kind: 'url', title: 'filme.mp4', url: 'https://x.test/a.mp4' },
    byId: 'p1',
    byName: 'Ana',
    now: 1,
    audience: 'channel',
    voiceChannel: false,
  });
  assert.equal(hidden.audience, 'channel');
  assert.equal(hidden.voiceChannel, false);
  const waiting = createParty({
    partyId: 'pt4',
    source: { kind: 'url', title: 'filme.mp4', url: 'https://x.test/a.mp4' },
    byId: 'p1',
    byName: 'Ana',
    now: 1,
    joinNow: false,
  });
  assert.deepEqual(waiting.participants, []);
  const seeded = createParty({
    partyId: 'pt5',
    source: { kind: 'file', title: 'filme.mp4', size: 1, pieceSize: 1, mimeType: 'video/mp4', manifestHash: 'ab' },
    byId: 'p1',
    byName: 'Ana',
    now: 1,
    joinNow: false,
  });
  assert.deepEqual(seeded.participants, ['p1']);
});

test('live do YouTube só fica marcada quando o link prova o formato', () => {
  const id = 'dQw4w9WgXcQ';
  assert.equal(isYouTubeLiveStyleUrl(`https://youtube.com/live/${id}`), true);
  assert.equal(isYouTubeLiveStyleUrl(`https://www.youtube.com/watch?v=${id}`), false);
  assert.equal(isYouTubeLiveStyleUrl(`https://youtu.be/${id}`), false);
  assert.equal(isYouTubeLiveStyleUrl('https://cdn.test/a.mp4'), false);
  assert.deepEqual(sanitizePartySource({
    kind: 'youtube',
    title: 'Jogo',
    videoId: id,
    url: `https://youtube.com/live/${id}?feature=share`,
  }), {
    kind: 'youtube',
    title: 'Jogo',
    videoId: id,
    live: true,
  });
  assert.deepEqual(sanitizePartySource({
    kind: 'youtube',
    title: 'Jogo',
    videoId: id,
    live: true,
    url: `https://www.youtube.com/watch?v=${id}`,
  }), {
    kind: 'youtube',
    title: 'Jogo',
    videoId: id,
  });
  assert.deepEqual(sanitizePartySource({
    kind: 'youtube',
    title: 'Jogo',
    videoId: id,
    live: true,
  }), {
    kind: 'youtube',
    title: 'Jogo',
    videoId: id,
  });
  assert.deepEqual(sanitizePartySource({
    kind: 'youtube',
    title: 'Jogo',
    videoId: id,
    url: 'https://youtube.com/live/abcdefghijk',
  }), {
    kind: 'youtube',
    title: 'Jogo',
    videoId: id,
  });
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

test('aceita somente ID de vídeo válido do Vimeo', () => {
  assert.deepEqual(sanitizePartySource({
    kind: 'vimeo', title: ' Vimeo ', videoId: '123456789', hash: 'Abcd1234ef',
  }), {
    kind: 'vimeo', title: 'Vimeo', videoId: '123456789', hash: 'Abcd1234ef',
  });
  assert.deepEqual(sanitizePartySource({
    kind: 'vimeo', title: 'Vimeo', videoId: '123456789', hash: '',
  }), {
    kind: 'vimeo', title: 'Vimeo', videoId: '123456789',
  });
  assert.equal(sanitizePartySource({ kind: 'vimeo', title: 'x', videoId: 'abc' }), null);
  assert.equal(sanitizePartySource({ kind: 'vimeo', title: 'x', videoId: '12345' }), null);
  assert.equal(sanitizePartySource({ kind: 'vimeo', title: 'x', videoId: '123456789', hash: 'nope!' }), null);
  assert.equal(sanitizePartySource({ kind: 'vimeo', title: 'x', videoId: '123456789<script>' }), null);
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
  const alone = withParticipant(party, 'p2', false);
  assert.equal(alone.hostId, '');
  const returned = withParticipant(alone, 'p1', true);
  assert.equal(returned.hostId, 'p1');
  assert.equal(canManagePartyQueue(returned, 'p1'), true);
  const staleHost = { ...returned, hostId: 'sumiu', participants: ['p1'] };
  assert.equal(canManagePartyQueue(staleHost, 'p1'), true);
  const stopped = advancePartyQueue(party, { expectedSeq: 1, position: 42 }, {
    byId: 'p2', byName: 'Bia', now: 2000,
  });
  assert.equal(stopped.playing, false);
  assert.equal(stopped.position, 42);
  assert.equal(stopped.seq, 2);
});

test('o fim do vídeo para a sessão e deixa a fila para quem escolher o próximo', () => {
  let party = createParty({
    partyId: 'pt1',
    source: { kind: 'url', title: 'atual', url: 'https://x.test/a.mp4' },
    byId: 'p1',
    byName: 'Ana',
    now: 1000,
  });
  party = withParticipant(party, 'p2', true);
  party = addPartyQueueItem(party, {
    id: 'q1',
    source: { kind: 'youtube', title: 'próximo', videoId: 'dQw4w9WgXcQ' },
    addedById: 'p2',
    addedByName: 'Bia',
    addedAt: 2000,
  });
  const ended = finishPartyPlayback(party, { expectedSeq: 1, position: 90 }, {
    byId: 'p2', byName: 'Bia', now: 3000,
  });
  assert.equal(ended.playing, false);
  assert.equal(ended.ended, true);
  assert.equal(ended.position, 90);
  assert.equal(ended.source.title, 'atual');
  assert.equal(ended.queue.length, 1);
  assert.equal(finishPartyPlayback(party, { expectedSeq: 2, position: 90 }, {
    byId: 'p2', byName: 'Bia', now: 3000,
  }), null);
  const again = applyControl(ended, { partyId: 'pt1', playing: true, position: 0 }, {
    byId: 'p2', byName: 'Bia', now: 4000,
  });
  assert.equal(again.ended, false);
  assert.equal(again.playing, true);
  assert.equal(again.position, 0);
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

test('trocar a fonte mantém a sessão e volta para o começo, pausada', () => {
  const party = createParty({
    partyId: 'pt-replace',
    source: { kind: 'stream', title: 'S1 E1 - Um', infoHash: 'ab'.repeat(20), fileIdx: 0, url: '', subtitles: [] },
    byId: 'p1',
    byName: 'Ana',
    now: 1,
  });
  const next = replacePartySource(party, {
    kind: 'stream',
    title: 'S1 E2 - Dois',
    infoHash: 'cd'.repeat(20),
    fileIdx: 0,
    url: '',
    subtitles: [],
  }, { byId: 'p1', byName: 'Ana', now: 2, overview: 'O segundo.' });
  assert.equal(next.source.title, 'S1 E2 - Dois');
  assert.equal(next.playing, false);
  assert.equal(next.position, 0);
  assert.equal(next.overview, 'O segundo.');
  assert.equal(next.partyId, party.partyId);
  assert.equal(replacePartySource(party, next.source, { byId: 'p9', byName: 'Bia', now: 3 }), null);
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

test('quem só assiste pausa e toca com intervalo, sem mudar posição nem velocidade', () => {
  const base = createParty({ partyId: 'v1', source: { kind: 'url', title: 't', url: 'https://x.test/' }, byId: 'p1', byName: 'Ana', now: 1000 });
  const playing = applyControl(base, { partyId: 'v1', playing: true, position: 10, playbackRate: 1.5 }, { byId: 'p1', byName: 'Ana', now: 1000 });
  // Seek de quem assiste (mesmo estado de play): ignorado.
  assert.equal(viewerControl(playing, { partyId: 'v1', playing: true, position: 500 }, { now: 3000 }), null);
  // Pausa: a posição vem da sala (10 + 2 s × 1.5), não do cliente.
  const pause = viewerControl(playing, { partyId: 'v1', playing: false, position: 500, playbackRate: 2 }, { now: 3000 });
  assert.equal(pause.position, 13);
  assert.equal(pause.playbackRate, 1.5);
  // Dentro do intervalo: recusado; depois dele: aceito.
  assert.equal(viewerControl(playing, { partyId: 'v1', playing: false, position: 0 }, { lastToggleAt: 3000, now: 5000 }), null);
  assert.ok(viewerControl(playing, { partyId: 'v1', playing: false, position: 0 }, { lastToggleAt: 3000, now: 7600 }));
});

test('só quem criou inicia a reprodução; live do YouTube libera a sessão', () => {
  const owner = { id: 'p1' };
  const guest = { id: 'p2' };
  const outsider = { id: 'p9' };
  const vod = createParty({
    partyId: 'start-vod',
    source: { kind: 'url', title: 't', url: 'https://x.test/a.mp4' },
    byId: 'p1',
    byName: 'Ana',
    now: 1,
  });
  const withGuest = withParticipant(vod, 'p2', true);
  assert.equal(canStartPartyPlayback(withGuest, owner), true);
  assert.equal(canStartPartyPlayback(withGuest, guest), false);
  const youtube = createParty({
    partyId: 'start-yt',
    source: { kind: 'youtube', title: 'Vídeo', videoId: 'dQw4w9WgXcQ' },
    byId: 'p1',
    byName: 'Ana',
    now: 1,
  });
  assert.equal(canStartPartyPlayback(withParticipant(youtube, 'p2', true), guest), false);
  const live = createParty({
    partyId: 'start-live',
    source: { kind: 'youtube', title: 'Ao vivo', videoId: 'dQw4w9WgXcQ', live: true },
    byId: 'p1',
    byName: 'Ana',
    now: 1,
  });
  const liveRoom = withParticipant(live, 'p2', true);
  assert.equal(canStartPartyPlayback(liveRoom, guest), true);
  assert.equal(canStartPartyPlayback(liveRoom, outsider), false);
  const hosted = { ...withGuest, hostId: 'p2', participants: ['p2'], createdById: 'p1' };
  assert.equal(canSteerParty(hosted, guest), true);
  assert.equal(canStartPartyPlayback(hosted, guest), false);
});

test('só o criador conduz; se ele saiu da sessão, o host assume', () => {
  const party = { partyId: 'c', createdById: 'p1', hostId: 'p1', participants: ['p1', 'p2'] };
  assert.equal(canSteerParty(party, { id: 'p1' }), true);
  assert.equal(canSteerParty(party, { id: 'p2' }), false);
  const left = { ...party, hostId: 'p2', participants: ['p2', 'p3'] };
  assert.equal(canSteerParty(left, { id: 'p2' }), true);
  assert.equal(canSteerParty(left, { id: 'p3' }), false);
});

test('convite vai para quem está fora da sessão, por canal ou por pessoa', () => {
  const party = { partyId: 'i1', createdById: 'p1', hostId: 'p1', participants: ['p1', 'p2'], audience: 'room' };
  const peers = [
    { id: 'p1', voiceChannelId: 'vc1' },
    { id: 'p2', voiceChannelId: 'vc1' },
    { id: 'p3', voiceChannelId: 'vc1' },
    { id: 'p4', voiceChannelId: 'vc2' },
    { id: 'enc', voiceChannelId: 'vc1', encoder: true },
    { id: 'p5', voiceChannelId: null },
  ];
  assert.deepEqual(partyInviteTargets(party, peers, { senderId: 'p2' }), ['p3', 'p4', 'p5']);
  assert.deepEqual(partyInviteTargets(party, peers, { senderId: 'p2', channelId: 'vc1' }), ['p3']);
  assert.deepEqual(partyInviteTargets(party, peers, { senderId: 'p2', peerIds: ['p5', 'p1', 'nope'] }), ['p5']);
  assert.deepEqual(partyInviteTargets(null, peers), []);
});

test('só anfitrião e administrador convidam; a sala é avisada quando a primeira pessoa entra', () => {
  const party = {
    partyId: 'i2',
    createdById: 'p1',
    hostId: 'p2',
    participants: ['p1', 'p2', 'p3'],
    admins: [{ peerId: 'p3' }],
    audience: 'room',
    viewersCanPlay: true,
  };
  assert.equal(canInviteToParty(party, { id: 'p1' }), true);
  assert.equal(canInviteToParty(party, { id: 'p3' }), true);
  assert.equal(canInviteToParty(party, { id: 'p2' }), false);
  assert.equal(canInviteToParty(party, { id: 'p9' }), false);
  const handed = { ...party, participants: ['p2'], admins: [] };
  assert.equal(canInviteToParty(handed, { id: 'p2' }), false);
  assert.equal(canInviteToParty(handed, { id: 'p1' }), true);
  const returned = { ...party, createdById: 'old', createdByClientId: 'ana-browser', participants: ['p2'], admins: [] };
  assert.equal(canInviteToParty(returned, { id: 'p8', clientId: 'ana-browser' }), true);
  assert.equal(partyJoinAnnounces({ ...party, participants: [] }, { id: 'p1' }), true);
  assert.equal(partyJoinAnnounces(party, { id: 'p3' }), false);
  assert.equal(partyJoinAnnounces({ ...party, participants: [], audience: 'channel' }, { id: 'p1' }), false);
});

test('convite pula quem já está, quem foi expulso e quem não vê a sessão de canal', () => {
  const now = 10_000;
  const party = {
    partyId: 'i1',
    createdById: 'host',
    hostId: 'host',
    participants: ['host', 'dentro'],
    audience: 'channel',
    channelId: 'vc-filme',
    kicks: [
      { peerId: 'expulso', until: now + 60_000 },
      { peerId: 'banido', clientId: 'c-ban', until: null },
      { peerId: 'velho', until: now - 1 },
    ],
  };
  const channels = [
    { id: 'vc-filme', kind: 'party', partyId: 'i1' },
    { id: 'vc-geral', kind: 'voice' },
    { id: 'vc-away', kind: 'away' },
  ];
  const peers = [
    { id: 'host', voiceChannelId: 'vc-geral' },
    { id: 'dentro', voiceChannelId: 'vc-filme' },
    { id: 'no-canal', voiceChannelId: 'vc-filme' },
    { id: 'fora', voiceChannelId: 'vc-geral' },
    { id: 'ausente', voiceChannelId: 'vc-away' },
    { id: 'expulso', voiceChannelId: 'vc-filme' },
    { id: 'banido', voiceChannelId: 'vc-filme' },
    { id: 'outro-ban', clientId: 'c-ban', voiceChannelId: 'vc-filme' },
    { id: 'velho', voiceChannelId: 'vc-filme' },
    { id: 'sem-canal', voiceChannelId: null },
    { id: 'enc', voiceChannelId: 'vc-filme', encoder: true },
  ];
  assert.deepEqual(
    partyInviteTargets(party, peers, { senderId: 'mod', now, channels }),
    ['no-canal', 'velho'],
  );
  const semHost = { ...party, participants: ['dentro'] };
  assert.deepEqual(
    partyInviteTargets(semHost, peers, { senderId: 'mod', now, channels }),
    ['host', 'no-canal', 'velho'],
  );
  const publica = { ...party, audience: 'room', channelId: undefined, kicks: [] };
  assert.deepEqual(
    partyInviteTargets(publica, peers, { senderId: 'host', now, channels }),
    ['no-canal', 'fora', 'ausente', 'expulso', 'banido', 'outro-ban', 'velho', 'sem-canal'],
  );
});

test('administrador tem os poderes do anfitrião e não encerra a sessão', () => {
  const party = createParty({
    partyId: 'adm',
    source: { kind: 'url', title: 't', url: 'https://x.test/a.mp4' },
    byId: 'host',
    byName: 'Ana',
    now: 1,
    admins: [
      { peerId: 'host' },
      { peerId: 'mod', clientId: 'mod-browser' },
      'play',
    ],
    adminPeerIds: new Set(['mod', 'play']),
    adminClientIds: new Map([['mod', 'mod-browser']]),
  });
  party.participants = ['host', 'mod', 'play', 'view'];
  assert.equal(party.viewersCanPlay, false);
  assert.equal(party.viewersCanQueue, false);
  assert.deepEqual(party.admins.map((admin) => admin.peerId), ['mod', 'play']);
  assert.equal(party.admins[0].clientId, 'mod-browser');
  assert.equal(party.admins[0].playPause, undefined);
  assert.equal(canEndParty(party, { id: 'mod' }), false);
  assert.equal(canEndParty(party, { id: 'host' }), true);
  assert.equal(canStartPartyPlayback(party, { id: 'mod' }), true);
  assert.equal(canSteerParty(party, { id: 'mod' }), true);
  assert.equal(canManagePartyQueue(party, 'mod'), true);
  assert.equal(canKickPartyViewer(party, 'mod'), true);
  assert.equal(canStartPartyPlayback(party, { id: 'play' }), true);
  assert.equal(canManagePartyQueue(party, 'play'), true);
  assert.equal(canKickPartyViewer(party, 'play'), true);
  assert.equal(canKickPartyViewer(party, 'view'), false);
  assert.equal(canStartPartyPlayback(party, { id: 'view' }), false);
  assert.equal(canSteerParty(party, { id: 'view' }), false);
  const replaced = assignPartyAdmins(party, [
    { peerId: 'host' },
    { peerId: 'play' },
    { peerId: 'sumiu' },
  ], new Set(['play']), new Map([['play', 'play-browser']]));
  assert.deepEqual(replaced.admins, [{ peerId: 'play', clientId: 'play-browser' }]);
  assert.deepEqual(sanitizePartyAdmins(
    [{ peerId: 'mod' }],
    { hostId: 'host', allowedIds: new Set(['mod']) },
  ), [{ peerId: 'mod' }]);
  claimPartyAdmin(party, { id: 'mod2', clientId: 'mod-browser' });
  assert.equal(party.admins.find((admin) => admin.clientId === 'mod-browser')?.peerId, 'mod2');
  const shown = publicParties(new Map([[party.partyId, party]]), new Set(['host', 'mod2']));
  assert.deepEqual(shown[0].admins, [{ peerId: 'mod2' }, { peerId: 'play' }]);
  assert.equal(shown[0].admins[0].clientId, undefined);
});

test('viewer não controla play nem fila sem a flag da sessão', () => {
  const party = createParty({
    partyId: 'flags',
    source: { kind: 'url', title: 't', url: 'https://x.test/a.mp4' },
    byId: 'host',
    byName: 'Ana',
    now: 1,
  });
  const withView = withParticipant(party, 'view', true);
  assert.equal(canSteerParty(withView, { id: 'view' }), false);
  assert.equal(canStartPartyPlayback(withView, { id: 'view' }), false);
  assert.equal(canEditPartyQueue(withView, 'view'), false);
  const play = applyPartyAccess(withView, { viewersCanPlay: true });
  assert.equal(canSteerParty(play, { id: 'view' }), true);
  assert.equal(canStartPartyPlayback(play, { id: 'view' }), true);
  assert.equal(canEditPartyQueue(play, 'view'), false);
  const queue = applyPartyAccess(play, { viewersCanQueue: true });
  assert.equal(canEditPartyQueue(queue, 'view'), true);
  assert.equal(canManagePartyQueue(queue, 'view'), false);
  const live = createParty({
    partyId: 'live',
    source: { kind: 'youtube', title: 'Ao vivo', videoId: 'dQw4w9WgXcQ', live: true },
    byId: 'host',
    byName: 'Ana',
    now: 1,
  });
  const liveRoom = withParticipant(live, 'view', true);
  assert.equal(canStartPartyPlayback(liveRoom, { id: 'view' }), true);
  assert.equal(canSteerParty(liveRoom, { id: 'view' }), false);
});

test('expulsão com prazo vence e banimento dura a sessão', () => {
  const party = createParty({
    partyId: 'kick',
    source: { kind: 'url', title: 't', url: 'https://x.test/a.mp4' },
    byId: 'host',
    byName: 'Ana',
    now: 1,
  });
  assert.equal(readPartyKick({ minutes: 7 }), null);
  assert.deepEqual(readPartyKick({ minutes: 10 }), { ban: false, minutes: 10 });
  assert.equal(readPartyKick({ ban: true }).ban, true);
  assert.equal(readPartyKick({ minutes: -1 }).ban, true);
  const timed = applyPartyKick(party, { id: 'view', clientId: 'c-view' }, { ban: false, minutes: 5, now: 1_000 });
  assert.equal(partyKickWaitMs(timed, { id: 'other', clientId: 'c-view' }, 1_000 + 4 * 60_000), 60_000);
  assert.equal(partyKickWaitMs(timed, { id: 'view' }, 1_000 + 5 * 60_000), 0);
  assert.deepEqual(prunePartyKicks(timed, 1_000 + 5 * 60_000).kicks, []);
  const banned = applyPartyKick(timed, { id: 'view', clientId: 'c-view' }, { ban: true, minutes: 0, now: 2_000 });
  assert.equal(partyKickWaitMs(banned, { id: 'novo', clientId: 'c-view' }, 2_000 + 24 * 60 * 60_000), Infinity);
  assert.equal(banned.kicks.length, 1);
  assert.equal(banned.kicks[0].until, null);
  const shown = publicParties(new Map([[banned.partyId, banned]]), new Set(['host']));
  assert.equal(shown[0].kicks[0].clientId, undefined);
  assert.equal(shown[0].kicks[0].until, null);
  assert.equal(shown[0].createdByClientId, undefined);
});
