import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nativeStreamEnabled, nativeStreamToStore } from './nativeStreamSetting.ts';

test('no app desktop a transmissão nativa vale sempre, mesmo com preferência antiga desligada', () => {
  assert.equal(nativeStreamEnabled(undefined, true), true);
  assert.equal(nativeStreamEnabled(false, true), true);
  assert.equal(nativeStreamEnabled(true, true), true);
});

test('no site não existe transmissão nativa', () => {
  assert.equal(nativeStreamEnabled(true, false), false);
  assert.equal(nativeStreamEnabled(undefined, false), false);
});

test('salvar no site preserva a preferência do app', () => {
  assert.equal(nativeStreamToStore(false, true, false), true);
  assert.equal(nativeStreamToStore(true, false, false), false);
});
