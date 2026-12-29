import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addPartyQueueItem,
  addPartySourceSubtitles,
  advancePartyQueue,
  canAdvancePartyQueue,
  finishPartyPlayback,
  applyControl,
  assignPartyAdmins,
  applyPartyKick,
  canKickPartyViewer,
  canSteerParty,
  canStartPartyPlayback,
  partyEveryoneReady,
  setPartySubtitleTiming,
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
  removedPartyQueueItems,
  restorePartyQueueItems,
  replacePartySource,
  sanitizePartyAudience,
  sanitizePartyName,
  sanitizePartyPoster,
  sanitizePartyQueueArt,
  sanitizePartySource,
  setPartyReady,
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

test('play espera quem está carregando o vídeo dentro do player', () => {
  const base = createParty({ partyId: 'pt1', source: { kind: 'url', title: 't', url: 'https://x.test/a.mp4' }, byId: 'p1', byName: 'Ana', now: 1 });
  assert.equal(partyEveryoneReady(base), true);
  const loading = setPartyReady(base, 'p1', false);
  assert.deepEqual(loading.readyPendingIds, ['p1']);
  assert.equal(partyEveryoneReady(loading), false);
  const ready = setPartyReady(loading, 'p1', true);
  assert.deepEqual(ready.readyPeerIds, ['p1']);
  assert.deepEqual(ready.readyPendingIds, []);
  assert.equal(partyEveryoneReady(ready), true);
  // Repetir o mesmo aviso não muda nada.
  assert.equal(setPartyReady(ready, 'p1', true), ready);
  // Quem não está na sessão não mexe no estado.
  assert.equal(setPartyReady(base, 'p9', false), base);
  // Valor estranho é descartado.
  assert.equal(setPartyReady(base, 'p1', 'talvez'), base);
});

test('sair do player libera a espera e trocar de vídeo zera a prontidão', () => {
  const base = createParty({ partyId: 'pt1', source: { kind: 'url', title: 't', url: 'https://x.test/a.mp4' }, byId: 'p1', byName: 'Ana', now: 1 });
  const loading = setPartyReady(base, 'p1', false);
  const away = setPartyReady(loading, 'p1', null);
  assert.deepEqual(away.readyPendingIds, []);
  assert.equal(partyEveryoneReady(away), true);
  const ready = setPartyReady(away, 'p1', true);
  const swapped = replacePartySource(ready, { kind: 'url', title: 'outro', url: 'https://x.test/b.mp4' }, { byId: 'p1', byName: 'Ana', now: 5 });
  assert.deepEqual(swapped.readyPeerIds, []);
  assert.deepEqual(swapped.readyPendingIds, []);
  const queued = playPartyQueueItem(
    addPartyQueueItem(swapped, { id: 'q1', source: { kind: 'stream', title: 'fila', infoHash: '', fileIdx: 0, url: 'https://x.test/c.mp4', subtitles: [] } }),
    { itemId: 'q1', expectedSeq: swapped.seq },
    { byId: 'p1', byName: 'Ana', now: 10 },
  );
  assert.deepEqual(queued.readyPeerIds, []);
  assert.deepEqual(queued.readyPendingIds, []);
});

test('quem entra com o vídeo já iniciado não segura o play', () => {
  const source = { kind: 'url', title: 't', url: 'https://x.test/a.mp4' };
  const actor = { byId: 'p1', byName: 'Ana', now: 10 };
  let party = createParty({ partyId: 'pt1', source, byId: 'p1', byName: 'Ana', now: 1 });
  // Retomar em 20:00 antes do primeiro play ainda espera todo mundo.
  party = applyControl(party, { partyId: 'pt1', playing: false, position: 1200 }, actor);
  party = withParticipant(party, 'p2', true);
  assert.equal(partyEveryoneReady(setPartyReady(party, 'p2', false)), false);

  party = applyControl(party, { partyId: 'pt1', playing: true, position: 1200 }, actor);
  const before = party;
  party = withParticipant(party, 'p3', true);
  assert.deepEqual([party.seq, party.playing, party.position, party.serverTs], [before.seq, before.playing, before.position, before.serverTs]);
  party = setPartyReady(party, 'p3', false);
  assert.deepEqual(party.readyLateIds, ['p3']);
  assert.deepEqual(party.readyPendingIds, []);
  assert.equal(setPartyReady(party, 'p3', false), party);
  party = applyControl(party, { partyId: 'pt1', playing: false, position: 1300 }, actor);
  assert.equal(partyEveryoneReady(party), true);
  assert.deepEqual(publicParties(new Map([['pt1', party]]), new Set(['p1', 'p3']))[0].readyLateIds, ['p3']);
  assert.deepEqual(publicParties(new Map([['pt1', party]]), new Set(['p1']))[0].readyLateIds, []);
  assert.deepEqual(setPartyReady(party, 'p3', true).readyLateIds, []);
  assert.deepEqual(withParticipant(party, 'p3', false).readyLateIds, []);

  // Outro vídeo, parado no começo: volta a esperar.
  const swapped = replacePartySource(party, { ...source, url: 'https://x.test/b.mp4' }, actor);
  assert.deepEqual(swapped.readyLateIds, []);
  assert.equal(partyEveryoneReady(setPartyReady(swapped, 'p3', false)), false);
});

test('live do YouTube não espera carregamento', () => {
  const live = createParty({
    partyId: 'pt1',
    source: { kind: 'youtube', title: 'ao vivo', videoId: 'dQw4w9WgXcQ', live: true },
    byId: 'p1',
    byName: 'Ana',
    now: 1,
  });
  const loading = setPartyReady(live, 'p1', false);
  assert.equal(partyEveryoneReady(loading), true);
  assert.deepEqual(publicParties(new Map([['pt1', loading]]), new Set(['p1']))[0].readyPendingIds, []);
});

test('quem sai da sessão some da prontidão', () => {
  let party = createParty({ partyId: 'pt1', source: { kind: 'url', title: 't', url: 'https://x.test/a.mp4' }, byId: 'p1', byName: 'Ana', now: 1 });
  party = withParticipant(party, 'p2', true);
  party = setPartyReady(party, 'p2', false);
  assert.deepEqual(party.readyPendingIds, ['p2']);
  party = withParticipant(party, 'p2', false);
  assert.deepEqual(party.readyPendingIds, []);
  assert.equal(partyEveryoneReady(party), true);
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

test('desfazer devolve os itens à mesma posição, com o autor original', () => {
  const item = (id) => ({ id, source: { kind: 'youtube', title: id, videoId: 'dQw4w9WgXcQ' }, addedById: 'p2', addedByName: 'Bia', addedAt: 2 });
  let party = createParty({ partyId: 'undo', source: { kind: 'url', title: 'atual', url: 'https://x.test/a.mp4' }, byId: 'p1', byName: 'Ana', now: 1 });
  for (const id of ['q1', 'q2', 'q3']) party = addPartyQueueItem(party, item(id));
  const without = removePartyQueueItem(party, 'q2');
  const removed = removedPartyQueueItems(party, without);
  assert.deepEqual(removed.map((entry) => [entry.item.id, entry.index]), [['q2', 1]]);
  const back = restorePartyQueueItems(without, removed);
  assert.deepEqual(back.queue.map((entry) => entry.id), ['q1', 'q2', 'q3']);
  assert.equal(back.queue[1].addedByName, 'Bia');
  assert.equal(back.queueSeq, without.queueSeq + 1);
  assert.equal(restorePartyQueueItems(back, removed), null);
  // Limpar tudo e alguém adicionar outro antes do desfazer: ninguém se perde.
  const cleared = clearPartyQueue(party);
  const all = removedPartyQueueItems(party, cleared);
  const restored = restorePartyQueueItems(addPartyQueueItem(cleared, item('q9')), all);
  assert.deepEqual(restored.queue.map((entry) => entry.id), ['q1', 'q2', 'q3', 'q9']);
});

test('sem quem criou na sala, evento vazio ou com uma pessoa só pode ser encerrado', () => {
  const party = withParticipant(createParty({ partyId: 'fim', source: { kind: 'url', title: 't', url: 'https://x.test/a.mp4' }, byId: 'host', byName: 'Ana', now: 1 }), 'eu', true);
  assert.equal(canEndParty(party, { id: 'eu' }, new Set(['host', 'eu'])), false);
  // "host" caiu da sala mas ainda consta nos participantes: não conta.
  assert.equal(canEndParty(party, { id: 'eu' }, new Set(['eu', 'outro'])), true);
  assert.equal(canEndParty(party, { id: 'outro' }, new Set(['eu', 'outro'])), false);
  assert.equal(canEndParty(party, { id: 'outro' }, new Set(['outro'])), true);
});

test('desfazer respeita o limite de 50 itens', () => {
  const item = (id) => ({ id, source: { kind: 'youtube', title: id, videoId: 'dQw4w9WgXcQ' }, addedById: 'p2', addedByName: 'Bia', addedAt: 2 });
  let party = createParty({ partyId: 'undo50', source: { kind: 'url', title: 'atual', url: 'https://x.test/a.mp4' }, byId: 'p1', byName: 'Ana', now: 1 });
  for (let i = 0; i < 50; i += 1) party = addPartyQueueItem(party, item(`q${i}`));
  assert.equal(restorePartyQueueItems(party, [{ item: item('extra'), index: 0 }]), null);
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
  assert.equal(next.playing, false);
  assert.equal(next.queueStart.at, next.serverTs);
  assert.equal(next.position, 0);
  assert.equal(next.seq, 2);
  assert.equal(next.queue.length, 0);
  assert.equal(advancePartyQueue(party, { expectedSeq: 2, position: 98 }, {
    byId: 'p2', byName: 'Bia', now: 3000,
  }), null);
});

test('quem só assiste avança sozinho só no fim confirmado e com próximo na fila', () => {
  let party = createParty({
    partyId: 'pt1',
    source: { kind: 'youtube', title: 'atual', videoId: 'dQw4w9WgXcQ' },
    byId: 'p1',
    byName: 'Ana',
    now: 1000,
  });
  party = withParticipant(party, 'p2', true);
  assert.equal(canAdvancePartyQueue(party, 'p1', party.seq), true, 'anfitrião pula a qualquer hora');
  assert.equal(canAdvancePartyQueue(party, 'p2', party.seq), false, 'viewer não pula o vídeo tocando');
  const withNext = addPartyQueueItem(party, {
    id: 'q1',
    source: { kind: 'vimeo', title: 'próximo', videoId: '76979871' },
    addedById: 'p1',
    addedByName: 'Ana',
    addedAt: 2000,
  });
  const ended = finishPartyPlayback(withNext, { expectedSeq: withNext.seq, position: 90 }, {
    byId: 'p2', byName: 'Bia', now: 3000,
  });
  assert.equal(canAdvancePartyQueue(ended, 'p2', ended.seq), true, 'viewer avança no avanço automático');
  assert.equal(canAdvancePartyQueue(ended, 'p2', ended.seq - 1), false, 'seq antigo não vale');
  assert.equal(canAdvancePartyQueue({ ...ended, queue: [] }, 'p2', ended.seq), false, 'sem próximo não avança');
  assert.equal(canAdvancePartyQueue(ended, 'p3', ended.seq), false, 'quem não está na sessão não avança');
  assert.equal(canAdvancePartyQueue(ended, 'p2', ended.seq), true, 'admin também pode');
  assert.equal(canAdvancePartyQueue({ ...ended, admins: [{ peerId: 'p2' }] }, 'p2', ended.seq), true);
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
  assert.equal(next.playing, false);
  assert.equal(next.queueStart.at, next.serverTs);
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
  assert.equal(canEndParty(party, { id: 'mod' }, new Set(['host', 'mod'])), false);
  assert.equal(canEndParty(party, { id: 'host' }, new Set(['host', 'mod'])), true);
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

test('arte do item da fila aceita só http(s) e descarta o resto', () => {
  assert.deepEqual(sanitizePartyQueueArt({
    poster: 'https://img.test/p.jpg',
    background: 'data:image/jpeg;base64,AAAA',
    logo: 'javascript:alert(1)',
    overview: ' Sinopse\n nova ',
  }), { poster: 'https://img.test/p.jpg', overview: 'Sinopse  nova' });
  assert.equal(sanitizePartyQueueArt({}), null);
  assert.equal(sanitizePartyQueueArt(null), null);
});

test('item da fila que entra troca capa, fundo, logo e sinopse da sessão', () => {
  let party = createParty({
    partyId: 'pt1',
    source: { kind: 'stream', title: 'Filme A', infoHash: 'b'.repeat(40), fileIdx: 0, url: '', subtitles: [] },
    byId: 'p1',
    byName: 'Ana',
    now: 10,
    poster: 'https://img.test/a-poster.jpg',
    background: 'https://img.test/a-bg.jpg',
    logo: 'https://img.test/a-logo.png',
    overview: 'Sinopse A',
  });
  party = addPartyQueueItem(party, {
    id: 'q1',
    source: { kind: 'stream', title: 'Filme B', infoHash: 'c'.repeat(40), fileIdx: 0, url: '', subtitles: [] },
    art: { poster: 'https://img.test/b-poster.jpg', background: 'https://img.test/b-bg.jpg', overview: 'Sinopse B' },
    addedById: 'p1',
    addedByName: 'Ana',
    addedAt: 11,
  });
  party = addPartyQueueItem(party, {
    id: 'q2',
    source: { kind: 'youtube', title: 'Clipe', videoId: 'dQw4w9WgXcQ' },
    addedById: 'p1',
    addedByName: 'Ana',
    addedAt: 12,
  });
  const actor = { byId: 'p1', byName: 'Ana', now: 20 };
  const b = advancePartyQueue(party, { expectedSeq: 1, position: 0 }, actor);
  assert.equal(b.poster, 'https://img.test/b-poster.jpg');
  assert.equal(b.background, 'https://img.test/b-bg.jpg');
  // O logo do filme A não pode ficar por cima do título do filme B.
  assert.equal('logo' in b, false);
  assert.equal(b.overview, 'Sinopse B');
  const clip = playPartyQueueItem(b, { itemId: 'q2', expectedSeq: b.seq }, actor);
  assert.equal('poster' in clip, false);
  assert.equal('background' in clip, false);
  assert.equal('overview' in clip, false);
  // Fim da fila sem próximo item: a sessão fica com a arte do que tocou por último.
  const alone = removePartyQueueItem(b, 'q2');
  const stopped = advancePartyQueue(alone, { expectedSeq: alone.seq, position: 5 }, actor);
  assert.equal(stopped.poster, 'https://img.test/b-poster.jpg');
});

test('legendas achadas pelo hash entram na fonte atual sem mexer no seq', () => {
  const hash = 'd'.repeat(40);
  let party = createParty({
    partyId: 'pt1',
    source: { kind: 'stream', title: 'Proxies', infoHash: hash, fileIdx: 0, url: '', subtitles: [{ lang: 'eng', label: 'Inglês', url: 'https://subs.test/en' }] },
    byId: 'p1',
    byName: 'Ana',
    now: 10,
  });
  party = withParticipant(party, 'p2', true);
  const msg = {
    infoHash: hash.toUpperCase(),
    fileIdx: 0,
    subtitles: [
      { lang: 'pob', label: 'Português (Brasil)', url: 'https://subs.test/pob' },
      { lang: 'eng', label: 'Inglês', url: 'https://subs.test/en' },
      { lang: 'x', url: 'javascript:alert(1)' },
    ],
  };
  const next = addPartySourceSubtitles(party, msg, 'p1');
  assert.deepEqual(next.source.subtitles.map((item) => item.url), ['https://subs.test/en', 'https://subs.test/pob']);
  assert.equal(next.seq, party.seq);
  // Nada novo: não reenvia o estado.
  assert.equal(addPartySourceSubtitles(next, msg, 'p1'), null);
  // Quem só assiste não mexe na lista da sessão.
  assert.equal(addPartySourceSubtitles(party, msg, 'p2'), null);
  // A fonte já mudou (outro arquivo do torrent): a lista antiga não entra.
  assert.equal(addPartySourceSubtitles(party, { ...msg, fileIdx: 1 }, 'p1'), null);
  assert.equal(addPartySourceSubtitles(party, { ...msg, infoHash: 'e'.repeat(40) }, 'p1'), null);
});

test('ajuste da legenda vale para a sala: o primeiro fica e some com a troca de vídeo', () => {
  const infoHash = 'd'.repeat(40);
  const source = { kind: 'stream', title: 'Filme', infoHash, fileIdx: 0, url: '', subtitles: [{ lang: 'en', label: 'en', url: 'https://subs.test/en' }] };
  let party = createParty({ partyId: 'pt1', source, byId: 'p1', byName: 'Ana', now: 10 });
  party = withParticipant(party, 'p2', true);
  const msg = { infoHash, fileIdx: 0, url: '', subtitleUrl: 'https://subs.test/en', offset: 16.2, scale: 1 };
  // Quem só assiste também mede.
  const next = setPartySubtitleTiming(party, msg, 'p2');
  assert.equal(next.seq, party.seq);
  const seen = (value) => publicParties(new Map([['pt1', value]]), new Set(['p1', 'p2']))[0].subtitleTiming;
  assert.deepEqual(seen(next), { url: 'https://subs.test/en', offset: 16.2, scale: 1 });
  // App antigo compara a fonte inteira: ela não pode mudar.
  assert.deepEqual(next.source, party.source);
  assert.equal(setPartySubtitleTiming(next, { ...msg, offset: 3 }, 'p1'), null);
  for (const bad of [{ offset: 181 }, { offset: '16' }, { offset: null }, { scale: 2 }, { scale: undefined }, { subtitleUrl: 'https://subs.test/outra' }, { subtitleUrl: null }, { fileIdx: 1 }]) {
    assert.equal(setPartySubtitleTiming(party, { ...msg, ...bad }, 'p1'), null, JSON.stringify(bad));
  }
  assert.equal(setPartySubtitleTiming(party, msg, 'p9'), null);
  const other = replacePartySource(next, { ...source, infoHash: 'e'.repeat(40) }, { byId: 'p1', byName: 'Ana', now: 20 });
  assert.equal(seen(other), undefined);
  assert.equal(setPartySubtitleTiming(other, { ...msg, infoHash: 'e'.repeat(40), offset: 2 }, 'p2').subtitleTiming.offset, 2);
});

test('legenda guarda o addon e sobe para "combina com o arquivo" pelo hash', () => {
  const party = createParty({
    partyId: 'pt1',
    source: { kind: 'stream', title: 'Filme', infoHash: '', fileIdx: 0, url: 'https://cdn.test/a.m3u8', subtitles: [{ lang: 'pob', label: 'pob', url: 'https://subs.test/pob', origin: 'OpenSubtitles v3' }] },
    byId: 'p1',
    byName: 'Ana',
    now: 10,
  });
  assert.equal(party.source.subtitles[0].origin, 'OpenSubtitles v3');
  assert.equal(party.source.subtitles[0].matched, undefined);
  const next = addPartySourceSubtitles(party, { url: 'https://cdn.test/a.m3u8', subtitles: [{ lang: 'pob', url: 'https://subs.test/pob', matched: true }] }, 'p1');
  assert.equal(next.source.subtitles.length, 1);
  assert.equal(next.source.subtitles[0].matched, true);
  assert.equal(next.source.subtitles[0].origin, 'OpenSubtitles v3');
  // Só `true` conta; outro valor é descartado.
  const odd = addPartySourceSubtitles(party, { url: 'https://cdn.test/a.m3u8', subtitles: [{ lang: 'pob', url: 'https://subs.test/pob', matched: 'sim' }] }, 'p1');
  assert.equal(odd, null);
});

test('legendas por hash também valem para fonte por link', () => {
  const party = createParty({
    partyId: 'pt1',
    source: { kind: 'stream', title: 'Filme', infoHash: '', fileIdx: 0, url: 'https://cdn.test/a.m3u8', subtitles: [] },
    byId: 'p1',
    byName: 'Ana',
    now: 10,
  });
  const next = addPartySourceSubtitles(party, { url: 'https://cdn.test/a.m3u8', subtitles: [{ lang: 'pob', url: 'https://subs.test/pob' }] }, 'p1');
  assert.equal(next.source.subtitles.length, 1);
  assert.equal(addPartySourceSubtitles(party, { url: 'https://cdn.test/b.m3u8', subtitles: [{ lang: 'pob', url: 'https://subs.test/pob' }] }, 'p1'), null);
});

test('fim falso no meio do filme não encerra a sessão', () => {
  const source = { kind: 'stream', title: 'filme', infoHash: 'a'.repeat(40), fileIdx: 0, url: '', subtitles: [] };
  let party = createParty({ partyId: 'pt1', source, byId: 'p1', byName: 'Ana', now: 0 });
  party = withParticipant(party, 'p2', true);
  party = { ...party, playing: true, position: 0, serverTs: 1000 };
  const actor = { byId: 'p2', byName: 'Bia' };
  const finish = { expectedSeq: party.seq, position: 6442 };
  // 10 min de filme: o player de uma pessoa perdeu a leitura e mandou a duração como posição.
  assert.equal(finishPartyPlayback(party, finish, { ...actor, now: 601_000 }), null);
  // Quando o relógio da sala chega lá, o fim vale.
  assert.equal(finishPartyPlayback(party, finish, { ...actor, now: 6_430_000 }).ended, true);
});

test('idioma original acompanha a fonte e só aceita código de idioma', () => {
  const raw = { kind: 'stream', title: 'filme', infoHash: 'a'.repeat(40), fileIdx: 0, url: '' };
  assert.equal(sanitizePartySource({ ...raw, originalLang: 'EN' }).originalLang, 'en');
  assert.equal(sanitizePartySource({ ...raw, originalLang: '<b>' }).originalLang, undefined);
  assert.equal('originalLang' in sanitizePartySource(raw), false);
});

test('fim repetido não mexe na sala que já terminou', () => {
  const actor = { byId: 'p1', byName: 'Ana', now: 200_000 };
  const party = { partyId: 'pt1', seq: 1, playing: true, position: 0, serverTs: 100_000, participants: ['p1'], source: { kind: 'youtube' }, queue: [] };
  const ended = finishPartyPlayback(party, { expectedSeq: 1, position: 90 }, actor);
  assert.equal(ended.ended, true);
  // O player do app continua parado no fim e avisa de novo, já com a sequência nova.
  assert.equal(finishPartyPlayback(ended, { expectedSeq: ended.seq, position: 90 }, actor), null);
  // Depois de "Ver de novo", o fim volta a valer.
  assert.equal(finishPartyPlayback({ ...ended, ended: false, playing: true }, { expectedSeq: ended.seq, position: 90 }, actor).ended, true);
});
