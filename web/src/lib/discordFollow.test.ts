import assert from 'node:assert/strict';
import { test } from 'node:test';
import { discordFollowMessage, discordFollowSubscription, discordOffer, discordSyncBlocker, shouldFollowJoin } from './discordFollow.ts';

const TOKEN = 'a'.repeat(43);
const base = { enabled: true, code: 'ABC234', inRoom: false, temporaryRoom: false, requested: false, currentCode: '', suppressedCode: null };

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
  assert.equal(shouldFollowJoin({ ...base, temporaryRoom: true }), true);
});

test('em sala do Discord troca para a do canal', () => {
  assert.equal(shouldFollowJoin({ ...base, inRoom: true, currentCode: 'ZZZ222' }), true);
});

test('em sala temporária não troca sozinho', () => {
  assert.equal(shouldFollowJoin({ ...base, inRoom: true, temporaryRoom: true, currentCode: 'ZZZ222' }), false);
});

test('em sala temporária troca quando a pessoa pediu a sincronização', () => {
  assert.equal(shouldFollowJoin({ ...base, inRoom: true, temporaryRoom: true, requested: true, currentCode: 'ZZZ222' }), true);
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

test('oferta aparece em sala temporária com canal diferente', () => {
  assert.equal(discordOffer({ enabled: true, code: 'ABC234', inRoom: true, temporaryRoom: true, currentCode: 'ZZZ222' }), 'ABC234');
});

test('oferta some sem canal de voz, no mesmo código, com modo desligado ou em sala do Discord', () => {
  const offer = { enabled: true, code: 'ABC234', inRoom: true, temporaryRoom: true, currentCode: 'ZZZ222' };
  assert.equal(discordOffer({ ...offer, code: null }), null);
  assert.equal(discordOffer({ ...offer, currentCode: 'ABC234' }), null);
  assert.equal(discordOffer({ ...offer, enabled: false }), null);
  assert.equal(discordOffer({ ...offer, temporaryRoom: false }), null);
  assert.equal(discordOffer({ ...offer, inRoom: false }), null);
  assert.equal(discordOffer({ ...offer, code: 'abc' }), null);
});

test('sincronizar exige o app, a conta conectada e o modo ligado, nesta ordem', () => {
  assert.equal(discordSyncBlocker({ desktop: false, enabled: false, sessionToken: '' }), 'desktop-only');
  assert.equal(discordSyncBlocker({ desktop: true, enabled: false, sessionToken: '' }), 'signed-out');
  assert.equal(discordSyncBlocker({ desktop: true, enabled: false, sessionToken: TOKEN }), 'follow-off');
  assert.equal(discordSyncBlocker({ desktop: true, enabled: true, sessionToken: TOKEN }), null);
});
