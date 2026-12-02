import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PeerInfo } from './types.ts';
import { collectStreamViewers } from './streamAudience.ts';

const peers: PeerInfo[] = [
  { id: 'me', nickname: 'Eu', isSharing: false },
  { id: 'host', nickname: 'Host', isSharing: true },
  { id: 'a', nickname: 'Ana', isSharing: false, watchingSharerId: 'host' },
  { id: 'b', nickname: 'Beto', isSharing: false, watchingSharerId: 'other' },
];

test('collectStreamViewers inclui peers com watchingSharerId e quem assiste neste cliente', () => {
  const viewers = collectStreamViewers(peers, 'host', 'me', ['host']);
  assert.deepEqual(viewers.map((p) => p.nickname), ['Ana', 'Eu']);
});

test('collectStreamViewers não inclui o transmissor', () => {
  const viewers = collectStreamViewers(peers, 'host', 'me', []);
  assert.deepEqual(viewers.map((p) => p.id), ['a']);
});