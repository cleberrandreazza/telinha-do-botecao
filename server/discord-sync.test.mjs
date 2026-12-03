import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allowSyncPush, syncTargets } from './discord-sync.mjs';

const room = { code: 'ABC234', password: null, discordPrivate: false };
const sub = (id, user, extra = {}) => ({ id, discordUserId: user, isDesktop: false, roomCode: null, ...extra });

test('chama só quem está no canal e ligou o opt-in', () => {
  const targets = syncTargets({ room, memberIds: ['u1', 'u2'], subscribers: [sub('p1', 'u1'), sub('p2', 'u3')] });
  assert.deepEqual(targets, ['p1']);
});

test('não chama quem já está nessa sala', () => {
  assert.deepEqual(syncTargets({ room, memberIds: ['u1'], subscribers: [sub('p1', 'u1', { roomCode: 'ABC234' })] }), []);
});

test('quem está em outra sala ainda recebe o chamado', () => {
  assert.deepEqual(syncTargets({ room, memberIds: ['u1'], subscribers: [sub('p1', 'u1', { roomCode: 'ZZZ222' })] }), ['p1']);
});

test('sala com senha ou privada não puxa ninguém', () => {
  const subs = [sub('p1', 'u1')];
  assert.deepEqual(syncTargets({ room: { ...room, password: 'x' }, memberIds: ['u1'], subscribers: subs }), []);
  assert.deepEqual(syncTargets({ room: { ...room, discordPrivate: true }, memberIds: ['u1'], subscribers: subs }), []);
});

test('prefere o desktop quando a mesma pessoa tem web e desktop abertos', () => {
  const targets = syncTargets({ room, memberIds: ['u1'], subscribers: [sub('web', 'u1'), sub('app', 'u1', { isDesktop: true })] });
  assert.deepEqual(targets, ['app']);
});

test('cooldown por canal', () => {
  const map = new Map();
  assert.equal(allowSyncPush(map, 'c1', 1000), true);
  assert.equal(allowSyncPush(map, 'c1', 5000), false);
  assert.equal(allowSyncPush(map, 'c2', 5000), true);
  assert.equal(allowSyncPush(map, 'c1', 32_000), true);
});
