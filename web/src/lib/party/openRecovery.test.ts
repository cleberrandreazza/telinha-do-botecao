import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canRetryOpen, openWithRecovery } from './openRecovery.ts';

const TIMEOUT = 'tempo esgotado aguardando metadados do torrent.';

test('falha passageira tenta de novo e abre sozinha', async () => {
  const failures: Array<[string, boolean]> = [];
  const waits: number[] = [];
  let calls = 0;
  const opened = await openWithRecovery({
    start: async () => { calls += 1; if (calls < 3) throw TIMEOUT; return 'video'; },
    stillWanted: () => true,
    onFailure: (message, recovering) => failures.push([message, recovering]),
    delays: [10, 20, 30],
    wait: async (ms) => { waits.push(ms); },
  });
  assert.equal(opened, 'video');
  assert.deepEqual(waits, [10, 20]);
  assert.deepEqual(failures, [[TIMEOUT, true], [TIMEOUT, true]]);
});

test('esgotadas as tentativas, a ultima falha avisa que parou', async () => {
  const recovering: boolean[] = [];
  const opened = await openWithRecovery({
    start: async () => { throw new Error(TIMEOUT); },
    stillWanted: () => true,
    onFailure: (_message, again) => recovering.push(again),
    delays: [1, 1],
    wait: async () => {},
  });
  assert.equal(opened, null);
  assert.deepEqual(recovering, [true, true, false]);
});

test('sair ou trocar de video durante a espera para as tentativas', async () => {
  let wanted = true;
  let calls = 0;
  const opened = await openWithRecovery({
    start: async () => { calls += 1; throw TIMEOUT; },
    stillWanted: () => wanted,
    onFailure: () => {},
    wait: async () => { wanted = false; },
  });
  assert.equal(opened, null);
  assert.equal(calls, 1);
});

test('fonte invalida e disco cheio nao ficam tentando', () => {
  assert.equal(canRetryOpen('A fonte não trouxe URL HTTP(S) nem um infoHash BitTorrent válido.'), false);
  assert.equal(canRetryOpen('a fonte respondeu 404 Not Found'), false);
  assert.equal(canRetryOpen('iniciar o download do torrent: There is not enough space on the disk. (os error 112)'), false);
  assert.equal(canRetryOpen('a fonte respondeu 503 Service Unavailable'), true);
  assert.equal(canRetryOpen(TIMEOUT), true);
});

test('arquivo que nao cabe no disco nao e tentado de novo', () => {
  assert.equal(canRetryOpen('sem espaço no disco: o arquivo tem 132,0 GB e há 18,0 GB livres'), false);
});
