import assert from 'node:assert/strict';
import { test } from 'node:test';
import { localStatusCopy, NO_PEERS_HINT_MS, type PartyLocalStatus } from './localStatus.ts';

const base: PartyLocalStatus = { torrent: true, peersLive: 0, peersConnecting: 0, peersSeen: 0, downloadMibps: 0, fileDone: 0, fileTotal: 2_000 };

test('fonte http nao mostra estado de torrent', () => {
  assert.equal(localStatusCopy({ ...base, torrent: false }, 0), null);
  assert.equal(localStatusCopy(null, 0), null);
});

test('mostra peers, velocidade e progresso enquanto baixa', () => {
  assert.deepEqual(localStatusCopy({ ...base, peersLive: 3, downloadMibps: 2.5, fileDone: 500 }, 1000), {
    line: 'Baixando de 3 peers · 2,5 MB/s · 25% do arquivo',
    stalled: false,
  });
  assert.equal(localStatusCopy({ ...base, peersLive: 1, downloadMibps: 0.25 }, 0)?.line, 'Baixando de 1 peer · 256 KB/s');
});

test('sem peer enviando por muito tempo sugere outra fonte', () => {
  assert.equal(localStatusCopy({ ...base, peersSeen: 4, peersConnecting: 2 }, 5000)?.line, 'Conectando aos peers (4 encontrados)…');
  assert.deepEqual(localStatusCopy({ ...base, peersSeen: 4 }, NO_PEERS_HINT_MS), {
    line: 'Nenhum dos 4 peers encontrados está enviando este arquivo. Tente outra fonte.',
    stalled: true,
  });
  assert.equal(localStatusCopy(base, NO_PEERS_HINT_MS)?.stalled, true);
  assert.equal(localStatusCopy(base, 1000)?.line, 'Procurando peers para este torrent…');
});
