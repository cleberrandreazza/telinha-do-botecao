import assert from 'node:assert/strict';
import { test } from 'node:test';
import { frameRateForNative, isCompatibleFallback, isNativeHostSignal, nativeHostIsBroadcasting, peerIdsToOffer, shareErrorText } from './nativeSharePath.ts';

test('fps na transmissão nativa respeita modo fixo ou mostra 60 no automático', () => {
  assert.equal(frameRateForNative(true, 'auto'), 60);
  assert.equal(frameRateForNative(true, '30'), 30);
  assert.equal(frameRateForNative(true, '60'), 60);
  assert.equal(frameRateForNative(false, 60), 60);
});

test('os dois encoders fechados pedem o modo compatível', () => {
  assert.equal(isCompatibleFallback('modo-compativel: nvenc: dll; mf: nenhum MFT'), true);
  assert.equal(isCompatibleFallback('MODO-COMPATIVEL: sem hardware'), true);
});

test('erro de sala não volta para o modo compatível', () => {
  assert.equal(isCompatibleFallback('Sala não encontrada.'), false);
  assert.equal(isCompatibleFallback('A transmissão nativa não entrou na sala a tempo.'), false);
});

test('a live nativa fica no encode, e o relay no navegador', () => {
  assert.equal(isNativeHostSignal({ type: 'stream-requested' }), true);
  assert.equal(isNativeHostSignal({ type: 'stop-watching' }), true);
  assert.equal(isNativeHostSignal({ type: 'peer-left' }), true);
  assert.equal(isNativeHostSignal({ type: 'answer' }), true);
  assert.equal(isNativeHostSignal({ type: 'answer', purpose: 'relay-fanout' }), false);
  assert.equal(isNativeHostSignal({ type: 'ice-candidate' }), true);
  assert.equal(isNativeHostSignal({ type: 'ice-candidate', linkRole: 'sender' }), true);
  assert.equal(isNativeHostSignal({ type: 'ice-candidate', linkRole: 'receiver' }), false);
  assert.equal(isNativeHostSignal({ type: 'ice-candidate', linkRole: 'relay' }), false);
  assert.equal(isNativeHostSignal({ type: 'offer' }), false);
  assert.equal(isNativeHostSignal({ type: 'peer-joined' }), true);
  assert.equal(isNativeHostSignal({ type: 'room-joined' }), true);
});

test('quem entra depois, e quem já está na sala, recebe offer', () => {
  assert.deepEqual(peerIdsToOffer([
    { id: 'host' },
    { id: 'p2' },
    { id: ' p2 ' },
    { id: '' },
    { id: 'p7' },
  ], 'host'), ['p2', 'p7']);
});

test('a telemetria da live nativa continua transmitindo sem MediaStream local', () => {
  assert.equal(nativeHostIsBroadcasting(true, false), true);
  assert.equal(nativeHostIsBroadcasting(false, true), true);
  assert.equal(nativeHostIsBroadcasting(false, false), false);
});

test('o texto do erro sai da mensagem, não de outro campo', () => {
  assert.equal(shareErrorText(new Error('modo-compativel: mf')), 'modo-compativel: mf');
  assert.equal(shareErrorText('Sala não encontrada.'), 'Sala não encontrada.');
  assert.equal(shareErrorText({ message: 'modo-compativel: nvenc' }), 'modo-compativel: nvenc');
});
