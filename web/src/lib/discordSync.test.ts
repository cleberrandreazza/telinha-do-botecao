import assert from 'node:assert/strict';
import { test } from 'node:test';
import { discordInviteAction, discordSyncSubscription } from './discordSync.ts';

const TOKEN = 'a'.repeat(43);

test('fora de sala: contagem com cancelar', () => {
  assert.equal(discordInviteAction({ inRoom: false, currentCode: '', inviteCode: 'ABC234' }), 'countdown');
});

test('em outra sala: pede confirmação, sem entrar sozinho', () => {
  assert.equal(discordInviteAction({ inRoom: true, currentCode: 'ZZZ222', inviteCode: 'ABC234' }), 'confirm');
});

test('já na sala chamada ou código inválido: ignora', () => {
  assert.equal(discordInviteAction({ inRoom: true, currentCode: 'ABC234', inviteCode: 'ABC234' }), 'ignore');
  assert.equal(discordInviteAction({ inRoom: false, currentCode: '', inviteCode: 'abc' }), 'ignore');
});

test('inscrição exige opt-in e sessão válida', () => {
  assert.equal(discordSyncSubscription(false, TOKEN), null);
  assert.equal(discordSyncSubscription(true, ''), null);
  assert.equal(discordSyncSubscription(true, TOKEN), TOKEN);
});
