import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addPartyQueueItem, advancePartyQueue, applyControl, applyPartyAccess, createParty,
  playPartyQueueItem, publicParties, replacePartySource, setPartyReady, withParticipant,
} from './party.mjs';
import { QUEUE_START_LIMIT_MS, QUEUE_START_SILENT_MS, queueStartDue, startQueued } from './party-queue-start.mjs';

const video = (id, extra = {}) => ({ kind: 'youtube', title: id, videoId: id, ...extra });
const actor = { byId: 'p1', byName: 'Ana', now: 1000 };
const T = actor.now;

/** Sala com dois no player e um item na fila. */
function room(next = video('b')) {
  let party = createParty({ partyId: 'pt1', source: video('a'), byId: 'p1', byName: 'Ana', now: 1 });
  party = withParticipant(party, 'p2', true);
  party = setPartyReady(setPartyReady(party, 'p1', true), 'p2', true);
  return addPartyQueueItem(party, { id: 'q1', source: next, addedById: 'p1', addedByName: 'Ana', addedAt: 1 });
}
const advance = (party) => advancePartyQueue(party, { expectedSeq: party.seq, position: 9 }, actor);

test('o próximo espera carregar para todos e começa do zero', () => {
  let party = advance(room());
  assert.equal(party.playing, false);
  // O player fecha e abre de novo: sair não libera a sala.
  party = setPartyReady(party, 'p1', null);
  party = setPartyReady(party, 'p1', false);
  party = setPartyReady(party, 'p1', true);
  assert.equal(queueStartDue(party, T + 2000), false, 'p2 ainda não falou nada');
  party = setPartyReady(party, 'p2', false);
  assert.equal(queueStartDue(party, T + QUEUE_START_SILENT_MS), false, 'p2 está carregando');
  party = setPartyReady(party, 'p2', true);
  assert.equal(queueStartDue(party, T + 4000), true);
  const playing = startQueued(party, T + 4000);
  assert.equal(playing.playing, true);
  assert.equal(playing.position, 0);
  assert.equal(playing.serverTs, T + 4000);
  assert.equal(playing.seq, party.seq + 1);
  assert.equal(queueStartDue(playing, T + 99_000), false);
});

test('quem não carrega não segura a sala para sempre', () => {
  let party = setPartyReady(setPartyReady(advance(room()), 'p1', true), 'p2', false);
  assert.equal(queueStartDue(party, T + QUEUE_START_LIMIT_MS - 1), false);
  assert.equal(queueStartDue(party, T + QUEUE_START_LIMIT_MS), true);
  party = startQueued(party, T + QUEUE_START_LIMIT_MS);
  assert.deepEqual(party.readyPendingIds, []);
  assert.deepEqual(party.readyLateIds, ['p2']);
});

test('com todos ainda carregando a sala espera, e quem sai deixa de contar', () => {
  let party = setPartyReady(setPartyReady(advance(room()), 'p1', false), 'p2', false);
  assert.equal(queueStartDue(party, T + 120_000), false);
  party = withParticipant(setPartyReady(party, 'p1', true), 'p2', false);
  assert.equal(queueStartDue(party, T + 1000), true);
  const silent = withParticipant(setPartyReady(advance(room()), 'p1', true), 'p2', false);
  assert.equal(queueStartDue(silent, T + 1000), true);
});

test('quem nunca avisa segura só por um tempo', () => {
  const party = advance(room());
  assert.equal(queueStartDue(party, T + QUEUE_START_SILENT_MS - 1), false);
  assert.equal(queueStartDue(party, T + QUEUE_START_SILENT_MS), true);
});

test('live e o mesmo vídeo de novo tocam na hora', () => {
  assert.equal(advance(room(video('b', { live: true }))).playing, true);
  assert.equal(advance(room(video('a'))).playing, true);
});

test('com a opção desligada o próximo espera o play, menos em "tocar agora"', () => {
  const off = applyPartyAccess(room(), { queueAutoplay: false });
  assert.equal(off.queueAutoplay, false);
  const party = setPartyReady(setPartyReady(advance(off), 'p1', true), 'p2', true);
  assert.equal(party.playing, false);
  assert.equal(party.started, false);
  assert.equal(queueStartDue(party, T + 999_000), false);
  const now = playPartyQueueItem(off, { itemId: 'q1', expectedSeq: off.seq }, actor);
  assert.equal(queueStartDue(setPartyReady(setPartyReady(now, 'p1', true), 'p2', true), T + 1000), true);
  assert.equal(applyPartyAccess(off, { queueAutoplay: true }).queueAutoplay, true);
  assert.equal(applyPartyAccess(off, { queueAutoplay: 'x' }), off);
});

test('play manual ou troca de vídeo cancelam a espera, e ela não vai para os clientes', () => {
  const party = advance(room());
  assert.equal(applyControl(party, { partyId: 'pt1', playing: true, position: 0 }, actor).queueStart, null);
  assert.equal(replacePartySource(party, video('c'), actor).queueStart, null);
  const [shown] = publicParties(new Map([['pt1', party]]), new Set(['p1', 'p2']));
  assert.equal('queueStart' in shown, false);
});
