import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clipboardInviteAction, extractInviteToken } from './discordInvite.ts';

test('acha o token só no formato da chave do Telinha', () => {
  assert.equal(extractInviteToken('olha TLN-abcDEF123_-456789abcd ok'), 'abcDEF123_-456789abcd');
  assert.equal(extractInviteToken('https://x.com/outra/coisa'), null);
  assert.equal(extractInviteToken('TLN-curto'), null);
  assert.equal(extractInviteToken('x'.repeat(3000)), null);
});

test('chave sempre pergunta, exceto na sala em que já está', () => {
  assert.equal(clipboardInviteAction({ inRoom: false, currentCode: '', inviteCode: 'ABC234' }), 'confirm');
  assert.equal(clipboardInviteAction({ inRoom: true, currentCode: 'ZZZ222', inviteCode: 'ABC234' }), 'confirm');
  assert.equal(clipboardInviteAction({ inRoom: true, currentCode: 'ABC234', inviteCode: 'ABC234' }), 'ignore');
  assert.equal(clipboardInviteAction({ inRoom: false, currentCode: '', inviteCode: 'abc' }), 'ignore');
});
