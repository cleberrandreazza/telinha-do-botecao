import assert from 'node:assert/strict';
import { test } from 'node:test';
import { discordFollowMessage, discordFollowSubscription, discordSyncBlocker, shouldFollowJoin } from './discordFollow.ts';

const TOKEN = 'a'.repeat(43);
const base = { enabled: true, code: 'ABC234', inRoom: false, currentCode: '', suppressedCode: null };

test('inscrição exige o modo ligado e uma sessão válida', () => {
  assert.equal(discordFollowSubscription(false, TOKEN), null);
  assert.equal(discordFollowSubscription(true, ''), null);
  assert.equal(discordFollowSubscription(true, TOKEN), TOKEN);
});

test('mensagem de inscricao pede ao servidor para seguir pelo gateway', () => {
  assert.equal(discordFollowMessage(false, TOKEN), null);
  assert.equal(discordFollowMessage(true, 'curto'), null);
  assert.deepEqual(discordFollowMessage(true, TOKEN), { type: 'discord-voice-state', discordSession: TOKEN, follow: true });
});

test('modo desligado nunca entra automaticamente, mesmo com código válido', () => {
  assert.equal(shouldFollowJoin({ ...base, enabled: false }), false);
});

test('fora de sala entra na sala do canal', () => {
  assert.equal(shouldFollowJoin(base), true);
});

test('em outra sala troca para a do canal', () => {
  assert.equal(shouldFollowJoin({ ...base, inRoom: true, currentCode: 'ZZZ222' }), true);
});

test('já na sala do canal não entra de novo', () => {
  assert.equal(shouldFollowJoin({ ...base, inRoom: true, currentCode: 'ABC234' }), false);
});

test('quem saiu da sala de propósito não volta sozinho', () => {
  assert.equal(shouldFollowJoin({ ...base, suppressedCode: 'ABC234' }), false);
  assert.equal(shouldFollowJoin({ ...base, suppressedCode: 'OUTRA2' }), true);
});

test('sem canal de voz ou com código inválido não entra', () => {
  assert.equal(shouldFollowJoin({ ...base, code: null }), false);
  assert.equal(shouldFollowJoin({ ...base, code: 'abc' }), false);
});

test('sincronizar exige o app, a conta conectada e o modo ligado, nesta ordem', () => {
  assert.equal(discordSyncBlocker({ desktop: false, enabled: false, sessionToken: '' }), 'desktop-only');
  assert.equal(discordSyncBlocker({ desktop: true, enabled: false, sessionToken: '' }), 'signed-out');
  assert.equal(discordSyncBlocker({ desktop: true, enabled: false, sessionToken: TOKEN }), 'follow-off');
  assert.equal(discordSyncBlocker({ desktop: true, enabled: true, sessionToken: TOKEN }), null);
});
