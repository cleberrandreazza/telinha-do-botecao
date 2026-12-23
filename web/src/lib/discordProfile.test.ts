import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DISCORD_PROFILE_KEY, readStoredDiscordProfile, resolveIdentity, storeDiscordProfile } from './discordProfile.ts';

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  };
}

const PROFILE = { username: 'zk', avatarUrl: 'https://cdn.discordapp.com/embed/avatars/1.png' };
const LOCAL = { nickname: 'local', avatarUrl: 'data:image/webp;base64,QUJD' };

test('perfil do Discord sobrevive a um recarregamento e so vale para a mesma sessao', () => {
  const storage = memoryStorage();
  storeDiscordProfile(storage, 'token-a', PROFILE);
  assert.deepEqual(readStoredDiscordProfile(storage, 'token-a'), PROFILE);
  assert.equal(readStoredDiscordProfile(storage, 'token-b'), null);
  assert.equal(readStoredDiscordProfile(storage, ''), null);
  storeDiscordProfile(storage, '', null);
  assert.equal(readStoredDiscordProfile(storage, 'token-a'), null);
});

test('perfil corrompido vira ausente', () => {
  const storage = memoryStorage();
  storage.setItem(DISCORD_PROFILE_KEY, '{');
  assert.equal(readStoredDiscordProfile(storage, 'token-a'), null);
  storage.setItem(DISCORD_PROFILE_KEY, JSON.stringify({ token: 'token-a', profile: { username: ' ' } }));
  assert.equal(readStoredDiscordProfile(storage, 'token-a'), null);
});

test('Discord conectado vence o perfil local', () => {
  assert.deepEqual(resolveIdentity(PROFILE, LOCAL), { nickname: 'zk', avatarUrl: PROFILE.avatarUrl });
  assert.deepEqual(resolveIdentity(null, LOCAL), LOCAL);
});

test('Discord sem foto nao mistura a foto local', () => {
  assert.deepEqual(resolveIdentity({ username: 'zk', avatarUrl: null }, LOCAL), { nickname: 'zk', avatarUrl: undefined });
});
