import assert from 'node:assert/strict';
import { test } from 'node:test';
import { liveCandidates, outsideStage } from './stageMenu.ts';

const peers = [
  { id: 'eu', isSharing: true, canWatch: true },
  { id: 'ana', isSharing: true, canWatch: true },
  { id: 'bia', isSharing: true, canWatch: false },
  { id: 'caio', isSharing: false, canWatch: true },
  { id: 'dani', isSharing: true, canWatch: true },
];

test('lista de lives deixa de fora a própria pessoa, quem não transmite e quem não pode assistir', () => {
  const list = liveCandidates(peers, 'eu', (peer) => peer.canWatch);
  assert.deepEqual(list.map((peer) => peer.id), ['ana', 'dani']);
});

test('menu mostra só as lives que não estão no palco', () => {
  const candidates = liveCandidates(peers, 'eu', (peer) => peer.canWatch);
  assert.deepEqual(outsideStage(candidates, ['ana']).map((peer) => peer.id), ['dani']);
  assert.deepEqual(outsideStage(candidates, []).map((peer) => peer.id), ['ana', 'dani']);
});

