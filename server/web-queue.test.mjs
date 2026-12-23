import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WEB_SEAT_HOLD_MS, callWebQueue, claimWebSeat, leaveWebQueue } from './web-queue.mjs';

const all = () => true;
const ids = (sharer) => (sharer.webQueue ?? []).map((entry) => entry.id);

test('com vaga entra direto; sem vaga vai para o fim da fila e mantém o lugar ao insistir', () => {
  const live = {};
  assert.equal(claimWebSeat(live, 'a', { taken: 1, limit: 2, now: 0 }), true);
  assert.equal(claimWebSeat(live, 'b', { taken: 2, limit: 2, now: 0 }), false);
  assert.equal(claimWebSeat(live, 'c', { taken: 2, limit: 2, now: 0 }), false);
  assert.equal(claimWebSeat(live, 'b', { taken: 2, limit: 2, now: 1 }), false);
  assert.deepEqual(ids(live), ['b', 'c']);
});

test('a vaga aberta é do primeiro da fila, e quem acabou de chegar não passa na frente', () => {
  const live = {};
  for (const id of ['b', 'c']) claimWebSeat(live, id, { taken: 2, limit: 2, now: 0 });
  // Abriu uma vaga e ninguém foi chamado ainda.
  assert.equal(claimWebSeat(live, 'novo', { taken: 1, limit: 2, now: 1 }), false);
  assert.deepEqual(callWebQueue(live, { taken: 1, limit: 2, now: 2, canWatch: all }), ['b']);
  assert.deepEqual(callWebQueue(live, { taken: 1, limit: 2, now: 3, canWatch: all }), [], 'uma vaga, um chamado');
  assert.equal(claimWebSeat(live, 'c', { taken: 1, limit: 2, now: 4 }), false, 'a vaga está guardada para b');
  assert.equal(claimWebSeat(live, 'b', { taken: 1, limit: 2, now: 5 }), true);
  assert.deepEqual(ids(live), ['c', 'novo']);
});

test('várias vagas de uma vez chamam na ordem de chegada', () => {
  const live = {};
  for (const id of ['a', 'b', 'c', 'd']) claimWebSeat(live, id, { taken: 2, limit: 2, now: 0 });
  assert.deepEqual(callWebQueue(live, { taken: 2, limit: 5, now: 1, canWatch: all }), ['a', 'b', 'c']);
  let taken = 2;
  for (const id of ['c', 'a', 'b']) {
    assert.equal(claimWebSeat(live, id, { taken, limit: 5, now: 2 }), true);
    taken += 1;
  }
  assert.deepEqual(callWebQueue(live, { taken, limit: 5, now: 3, canWatch: all }), []);
  assert.deepEqual(ids(live), ['d']);
});

test('quem desiste, sai da sala ou não aparece a tempo perde o lugar', () => {
  const live = {};
  for (const id of ['a', 'b', 'c', 'd']) claimWebSeat(live, id, { taken: 2, limit: 2, now: 0 });
  leaveWebQueue(live, 'a');
  assert.deepEqual(callWebQueue(live, { taken: 1, limit: 2, now: 1, canWatch: (id) => id !== 'b' }), ['c']);
  const late = 1 + WEB_SEAT_HOLD_MS;
  assert.deepEqual(callWebQueue(live, { taken: 1, limit: 2, now: late, canWatch: all }), ['d']);
  assert.deepEqual(ids(live), ['d']);
});

test('o limite que cai antes de o chamado chegar não derruba nem passa do teto', () => {
  const live = {};
  claimWebSeat(live, 'a', { taken: 5, limit: 5, now: 0 });
  assert.deepEqual(callWebQueue(live, { taken: 4, limit: 5, now: 1, canWatch: all }), ['a']);
  assert.equal(claimWebSeat(live, 'a', { taken: 4, limit: 2, now: 2 }), false);
  assert.deepEqual(ids(live), ['a'], 'continua o primeiro da fila');
  assert.deepEqual(callWebQueue(live, { taken: 4, limit: 2, now: 3, canWatch: all }), []);
});
