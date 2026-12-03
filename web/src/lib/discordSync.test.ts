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

import { clipboardInviteAction, extractInviteToken } from './discordSync.ts';

test('acha o token só no formato do link do Telinha', () => {
  assert.equal(extractInviteToken('olha https://x.onrender.com/discord/invite/abcDEF123_-456789abcd ok'), 'abcDEF123_-456789abcd');
  assert.equal(extractInviteToken('https://x.com/outra/coisa'), null);
  assert.equal(extractInviteToken('/discord/invite/curto'), null);
  assert.equal(extractInviteToken('x'.repeat(3000)), null);
});

test('link da área de transferência sempre pergunta', () => {
  assert.equal(clipboardInviteAction({ inRoom: false, currentCode: '', inviteCode: 'ABC234' }), 'confirm');
  assert.equal(clipboardInviteAction({ inRoom: true, currentCode: 'ABC234', inviteCode: 'ABC234' }), 'ignore');
});
