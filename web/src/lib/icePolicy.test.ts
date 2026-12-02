import assert from 'node:assert/strict';
import { test } from 'node:test';
import { iceServersFromEnv, iceTransportPolicy, shouldHoldIceCandidate, turnServerUrls, uniqueIceCandidates } from './icePolicy.ts';

test('TURN próprio substitui o relay público e aceita turns', () => {
  const servers = iceServersFromEnv({
    url: 'turns:turn.example:443',
    user: 'conta',
    password: 'segredo',
  });
  const turn = servers.find((server) => server.username === 'conta');
  assert.deepEqual(turn?.urls, ['turns:turn.example:443']);
  assert.equal(turn?.credential, 'segredo');
  assert.equal(servers.some((server) => JSON.stringify(server.urls).includes('openrelayproject')), false);
  assert.deepEqual(turnServerUrls('turn.example', 'tcp'), ['turn:turn.example:443?transport=tcp']);
  assert.deepEqual(turnServerUrls('turn.example', 'udp'), [
    'turn:turn.example:3478',
    'turn:turn.example:443?transport=tcp',
  ]);
});

test('sem variável não anuncia relay: o público responde 400', () => {
  const servers = iceServersFromEnv({});
  assert.equal(servers.some((server) => JSON.stringify(server.urls).includes('stun.l.google.com')), true);
  assert.equal(servers.some((server) => JSON.stringify(server.urls).includes('turn:')), false);
});

test('candidato repetido não entra de novo e a ordem fica', () => {
  const lines = uniqueIceCandidates([
    { candidate: 'a host' },
    { candidate: 'b srflx' },
    { candidate: 'a host' },
  ]);
  assert.deepEqual(lines.map((line) => line.candidate), ['a host', 'b srflx']);
});

test('candidato que chega antes da offer fica na fila', () => {
  assert.equal(shouldHoldIceCandidate(false, false), true);
  assert.equal(shouldHoldIceCandidate(true, false), true);
  assert.equal(shouldHoldIceCandidate(true, true), false);
});

test('force relay só liga com a flag de teste', () => {
  assert.equal(iceTransportPolicy(false), 'all');
  assert.equal(iceTransportPolicy(true), 'relay');
});
