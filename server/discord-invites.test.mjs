import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createInviteStore } from './discord-invites.mjs';

test('o link resolve para a sala e expira', () => {
  let t = 1000;
  const store = createInviteStore({ ttlMs: 60_000, now: () => t });
  const token = store.create('ABC234');
  assert.match(token, /^[A-Za-z0-9_-]{16,32}$/);
  assert.equal(store.resolve(token), 'ABC234');
  t += 60_001;
  assert.equal(store.resolve(token), null);
});

test('token desconhecido ou malformado não resolve', () => {
  const store = createInviteStore();
  assert.equal(store.resolve('curto'), null);
  assert.equal(store.resolve('x'.repeat(22)), null);
  assert.equal(store.resolve(undefined), null);
});

test('cada /telinha gera um token diferente', () => {
  const store = createInviteStore();
  assert.notEqual(store.create('ABC234'), store.create('ABC234'));
});

import { formatInviteKey } from './discord-invites.mjs';
test('a chave leva um prefixo reconhecível', () => {
  assert.equal(formatInviteKey('abc'), 'TLN-abc');
});
