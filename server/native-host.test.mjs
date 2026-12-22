import assert from 'node:assert/strict';
import test from 'node:test';
import { encoderFor, readEncoder, relaySpeaker, signalDestination, visibleHost } from './native-host.mjs';

test('só o encode nativo se anuncia como encoder', () => {
  assert.equal(readEncoder({ encoder: true }), true);
  assert.equal(readEncoder({}), false);
  assert.equal(readEncoder(null), false);
});

test('o encode acha o app que já está na sala pelo clientId', () => {
  const peers = new Map([
    ['app', { id: 'app', clientId: 'desktop01', encoder: false }],
    ['outro', { id: 'outro', clientId: 'desktop01', encoder: true }],
  ]);
  assert.equal(visibleHost(peers, { id: 'enc', clientId: 'desktop01' })?.id, 'app');
  assert.equal(visibleHost(peers, { id: 'enc', clientId: '' }), null);
});

test('pedido e resposta de quem assiste vão para o encode, com o id visível', () => {
  const encoder = { id: 'enc', encoder: true, encoderHostId: 'app' };
  const peers = new Map([['enc', encoder]]);
  assert.equal(encoderFor(peers, 'app')?.id, 'enc');
  assert.equal(encoderFor(peers, 'enc'), null);
  assert.equal(relaySpeaker(encoder), 'app');
  assert.equal(relaySpeaker({ id: 'app', encoder: false, encoderHostId: null }), 'app');
});

test('voz, arquivo do chat e watch party vão para o app, não para o encode', () => {
  const host = { id: 'h1', encoder: false };
  const encoder = { id: 'e1', encoder: true, encoderHostId: 'h1' };
  const peers = new Map([['h1', host], ['e1', encoder]]);
  assert.equal(signalDestination(peers, host, undefined), encoder);
  assert.equal(signalDestination(peers, host, 'native-relay'), encoder);
  assert.equal(signalDestination(peers, host, 'room-comms'), host);
  assert.equal(signalDestination(peers, host, 'chat-file'), host);
  assert.equal(signalDestination(peers, host, 'party-swarm'), host);
  // Relay de outra live: quem responde é o nó do app, não o encode da live própria.
  assert.equal(signalDestination(peers, host, 'native-relay', 'outra-live'), host);
  assert.equal(signalDestination(peers, host, 'native-relay', 'h1'), encoder);
  // Sem transmissão nativa, tudo vai para o app.
  const alone = new Map([['h1', host]]);
  assert.equal(signalDestination(alone, host, undefined), host);
});
