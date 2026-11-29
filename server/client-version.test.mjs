import assert from 'node:assert/strict';
import test from 'node:test';
import { clientNeedsUpdate, parseSemver } from './client-version.mjs';

test('a versão com v e o patch entram na comparação', () => {
  assert.deepEqual(parseSemver('v0.1.6'), [0, 1, 6]);
  assert.equal(parseSemver('1.0'), null);
  assert.equal(clientNeedsUpdate('0.1.5', '0.1.6', true), true);
  assert.equal(clientNeedsUpdate('v0.1.6', '0.1.6', true), false);
  assert.equal(clientNeedsUpdate('0.2.0', '0.1.6', true), false);
});

test('o site segue e o app sem versão precisa atualizar', () => {
  assert.equal(clientNeedsUpdate('0.0.1', '0.1.6', false), false);
  assert.equal(clientNeedsUpdate('', '0.1.6', true), true);
  assert.equal(clientNeedsUpdate(undefined, '0.1.7', true), true);
  assert.equal(clientNeedsUpdate('0.1.5', '', true), false);
});
