import assert from 'node:assert/strict';
import test from 'node:test';
import { encoderFor, readEncoder, relaySpeaker, visibleHost } from './native-host.mjs';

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
