import assert from 'node:assert/strict';
import { test } from 'node:test';
import { frameRateForNative, isCompatibleFallback, isNativeHostSignal, shareErrorText } from './nativeSharePath.ts';

test('a transmissão nativa não passa de 30 FPS', () => {
  assert.equal(frameRateForNative(true, 60), 30);
  assert.equal(frameRateForNative(true, 30), 30);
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
  assert.equal(isNativeHostSignal({ type: 'peer-left' }), true);
  assert.equal(isNativeHostSignal({ type: 'answer' }), true);
  assert.equal(isNativeHostSignal({ type: 'answer', purpose: 'relay-fanout' }), false);
  assert.equal(isNativeHostSignal({ type: 'ice-candidate' }), true);
  assert.equal(isNativeHostSignal({ type: 'ice-candidate', linkRole: 'sender' }), true);
  assert.equal(isNativeHostSignal({ type: 'ice-candidate', linkRole: 'receiver' }), false);
  assert.equal(isNativeHostSignal({ type: 'ice-candidate', linkRole: 'relay' }), false);
  assert.equal(isNativeHostSignal({ type: 'offer' }), false);
  assert.equal(isNativeHostSignal({ type: 'peer-joined' }), false);
});

test('o texto do erro sai da mensagem, não de outro campo', () => {
  assert.equal(shareErrorText(new Error('modo-compativel: mf')), 'modo-compativel: mf');
  assert.equal(shareErrorText('Sala não encontrada.'), 'Sala não encontrada.');
  assert.equal(shareErrorText({ message: 'modo-compativel: nvenc' }), 'modo-compativel: nvenc');
});
