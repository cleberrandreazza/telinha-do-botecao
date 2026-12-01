import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nativeStreamEnabled, nativeStreamToStore } from './nativeStreamSetting.ts';

test('a transmissão nativa começa desligada', () => {
  assert.equal(nativeStreamEnabled(undefined, true), false);
  assert.equal(nativeStreamEnabled(false, true), false);
});

test('ligada só conta no desktop', () => {
  assert.equal(nativeStreamEnabled(true, true), true);
  assert.equal(nativeStreamEnabled(true, false), false);
});

test('um valor que não é true fica desligado', () => {
  assert.equal(nativeStreamEnabled('true', true), false);
  assert.equal(nativeStreamEnabled(1, true), false);
});

test('salvar no site preserva a preferência do app', () => {
  assert.equal(nativeStreamToStore(false, true, false), true);
  assert.equal(nativeStreamToStore(true, false, false), false);
});

test('salvar no desktop grava o que a pessoa escolheu', () => {
  assert.equal(nativeStreamToStore(true, false, true), true);
  assert.equal(nativeStreamToStore(false, true, true), false);
});
