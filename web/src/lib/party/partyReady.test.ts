import { test } from 'node:test';
import assert from 'node:assert/strict';
import { partyEveryoneReady, partyPendingReadyIds, partyReadyAgrees, partyReadyWaitLabel } from './partyReady.ts';

test('servidor antigo, sem as listas, não trava o play', () => {
  assert.deepEqual(partyPendingReadyIds(undefined), []);
  assert.deepEqual(partyPendingReadyIds(null), []);
  assert.deepEqual(partyPendingReadyIds({}), []);
  assert.equal(partyEveryoneReady({}), true);
  assert.equal(partyEveryoneReady(undefined), true);
  assert.equal(partyReadyWaitLabel({}), null);
});

test('quem está carregando no player segura a sala', () => {
  const loading = { readyPendingIds: ['p2'] };
  assert.equal(partyEveryoneReady(loading), false);
  assert.deepEqual(partyPendingReadyIds(loading), ['p2']);
  assert.equal(partyReadyWaitLabel(loading), 'Aguardando 1 participante carregar o vídeo…');
  assert.equal(
    partyReadyWaitLabel({ readyPendingIds: ['p2', 'p3'] }),
    'Aguardando 2 participantes carregarem o vídeo…',
  );
});

test('quem entra com o video ja iniciado nao segura a sala', () => {
  const late = { readyPendingIds: [], readyLateIds: ['eu'] };
  assert.equal(partyEveryoneReady(late), true);
  assert.equal(partyReadyWaitLabel(late), null);
  assert.equal(partyReadyAgrees(late, 'eu', false), true);
  assert.equal(partyReadyAgrees(late, 'eu', true), false);
});

test('lista vazia libera o play', () => {
  assert.equal(partyEveryoneReady({ readyPendingIds: [] }), true);
  assert.equal(partyReadyWaitLabel({ readyPendingIds: [] }), null);
});

test('aviso de carregando perdido pelo servidor e detectado para reenvio', () => {
  assert.equal(partyReadyAgrees({ readyPendingIds: [] }, 'eu', false), false);
  assert.equal(partyReadyAgrees({ readyPendingIds: ['eu'] }, 'eu', false), true);
  assert.equal(partyReadyAgrees({ readyPendingIds: ['eu'] }, 'eu', true), false);
  assert.equal(partyReadyAgrees({ readyPendingIds: ['eu'] }, 'eu', null), false);
  assert.equal(partyReadyAgrees({ readyPendingIds: [], readyPeerIds: ['eu'] }, 'eu', true), true);
  assert.equal(partyReadyAgrees({ readyPendingIds: ['outro'] }, '', false), true);
});
