import assert from 'node:assert/strict';
import { test } from 'node:test';
import { relayEvents, verdict } from './relay-report.mjs';

const OK = '[log] [WebRTC] relay de p1 via b entregando: trocando sem corte';
const BAD = '[log] [WebRTC] relay de p1 via b não entregou vídeo em 12s: voltando ao envio direto';
const READY = 'troca de rota peer=a motivo=relay-tree-ready';
const viewer = (id, peerId, parentId, log = '', extra = {}) => ({
  result: { id, peerId, joined: true, firstVideoMs: 900, maxGapMs: 1000, liveAtEnd: true,
    plans: parentId ? [{ sharerId: 'p1', hops: [{ peerId, parentId, hop: 1 }] }] : [], ...extra },
  events: relayEvents(log),
});
const root = viewer('p3', 'b', 'p1');
const root2 = viewer('p4', 'c', 'p1');

test('relay entregou e o host cortou o direto', () => {
  assert.equal(verdict([viewer('p2', 'a', 'b', OK), root, root2], READY).status, 'RELAY OK');
  assert.equal(verdict([viewer('p2', 'a', 'b', OK), root, root2], null).status, 'RELAY OK');
  assert.equal(verdict([viewer('p2', 'a', 'b', OK), root, root2], '').status, 'INCONCLUSIVO');
});
test('quem ja entra pelo relay tambem conta, sem repetir o evento', () => {
  const direct = '[log] [WebRTC] relay de p1 via b entregando: em uso';
  assert.equal(relayEvents(`${OK}\n${direct}`).length, 1);
  assert.equal(verdict([viewer('p2', 'a', 'b', direct), root, root2], READY).status, 'RELAY OK');
});
test('elo falhou sem tela preta, inclusive depois de ter entregado', () => {
  assert.equal(verdict([viewer('p2', 'a', 'b', BAD), root, root2], '').status, 'PROTEÇÃO OK');
  assert.equal(verdict([viewer('p2', 'a', 'b', `${OK}\n${BAD}`), root, root2], READY).status, 'PROTEÇÃO OK');
});
test('tela preta ou congelamento atrás do relay falha', () => {
  assert.equal(verdict([viewer('p2', 'a', 'b', BAD, { firstVideoMs: null, maxGapMs: null }), root, root2], '').status, 'FALHOU');
  assert.equal(verdict([viewer('p2', 'a', 'b', OK, { maxGapMs: 4500 }), root, root2], READY).status, 'FALHOU');
  assert.equal(verdict([viewer('p2', 'a', 'b', OK, { liveAtEnd: false }), root, root2], READY).status, 'FALHOU');
});
test('sem direto, sem relay escolhido ou sem dados é inconclusivo', () => {
  assert.equal(verdict([viewer('p2', 'a', null, '', { firstVideoMs: null }), root, root2], '').status, 'INCONCLUSIVO');
  assert.equal(verdict([viewer('p2', 'a', 'p1'), root, root2], '').status, 'INCONCLUSIVO');
  assert.equal(verdict([root, root2], '').status, 'INCONCLUSIVO');
});
test('desktop atrás do relay registra pelo nó, e o tronco não conta como relay', () => {
  const swap = '[log] [WebRTC] relay de p1 via __local_self__ entregando: trocando sem corte';
  const node = (parent) => `[log] [WebRTC] nó relay de p1 entregando por ${parent}`;
  const lost = '[log] [WebRTC] pai b do nó relay de p1 parou há 3001 ms: pedindo outro';
  assert.deepEqual(relayEvents(`${swap}\n${node('b')}`), [{ kind: 'ok', parent: 'b' }]);
  assert.deepEqual(relayEvents(`${swap}\n${node('p1')}`), []);
  assert.deepEqual(relayEvents(lost), [{ kind: 'falha', parent: 'b', why: 'parou há 3001 ms' }]);
  assert.deepEqual(relayEvents('[log] [WebRTC] pai b do nó relay de p1 saiu: pedindo outro'), []);
  assert.equal(verdict([viewer('p2', 'a', 'b', node('b')), root, root2], READY).status, 'RELAY OK');
  assert.equal(verdict([viewer('p2', 'a', 'b', `${node('b')}\n${lost}`), root, root2], READY).status, 'PROTEÇÃO OK');
});
test('o corte do direto precisa ser de quem está atrás do relay', () => {
  const trunk = 'troca de rota peer=b motivo=relay-tree-ready';
  assert.equal(verdict([viewer('p2', 'a', 'b', OK), root, root2], trunk).status, 'INCONCLUSIVO');
});
test('com dois resultados falta um espectador', () => {
  assert.equal(verdict([viewer('p2', 'a', 'b', OK), root], READY).status, 'INCONCLUSIVO');
});
