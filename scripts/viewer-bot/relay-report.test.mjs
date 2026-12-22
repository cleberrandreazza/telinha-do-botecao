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

test('relay entregou e o host cortou o direto', () => {
  assert.equal(verdict([viewer('p2', 'a', 'b', OK), root], READY).status, 'RELAY OK');
  assert.equal(verdict([viewer('p2', 'a', 'b', OK), root], null).status, 'RELAY OK');
  assert.equal(verdict([viewer('p2', 'a', 'b', OK), root], '').status, 'INCONCLUSIVO');
});
test('quem ja entra pelo relay tambem conta, sem repetir o evento', () => {
  const direct = '[log] [WebRTC] relay de p1 via b entregando: em uso';
  assert.equal(relayEvents(`${OK}\n${direct}`).length, 1);
  assert.equal(verdict([viewer('p2', 'a', 'b', direct), root], READY).status, 'RELAY OK');
});
test('elo falhou sem tela preta, inclusive depois de ter entregado', () => {
  assert.equal(verdict([viewer('p2', 'a', 'b', BAD), root], '').status, 'PROTEÇÃO OK');
  assert.equal(verdict([viewer('p2', 'a', 'b', `${OK}\n${BAD}`), root], READY).status, 'PROTEÇÃO OK');
});
test('tela preta ou congelamento atrás do relay falha', () => {
  assert.equal(verdict([viewer('p2', 'a', 'b', BAD, { firstVideoMs: null, maxGapMs: null }), root], '').status, 'FALHOU');
  assert.equal(verdict([viewer('p2', 'a', 'b', OK, { maxGapMs: 3500 }), root], READY).status, 'FALHOU');
  assert.equal(verdict([viewer('p2', 'a', 'b', OK, { liveAtEnd: false }), root], READY).status, 'FALHOU');
});
test('sem direto, sem relay escolhido ou sem dados é inconclusivo', () => {
  assert.equal(verdict([viewer('p2', 'a', null, '', { firstVideoMs: null }), root], '').status, 'INCONCLUSIVO');
  assert.equal(verdict([viewer('p2', 'a', 'p1'), root], '').status, 'INCONCLUSIVO');
  assert.equal(verdict([root], '').status, 'INCONCLUSIVO');
});
