import assert from 'node:assert/strict';
import { test } from 'node:test';
import { channelInviteCounts, inviteCandidates, inviteResultLabel } from './partyInvite.ts';

const peers = [
  { id: 'eu', voiceChannelId: 'vc1' },
  { id: 'ana', voiceChannelId: 'vc1' },
  { id: 'bia', voiceChannelId: 'vc1' },
  { id: 'caio', voiceChannelId: 'vc2' },
  { id: 'dani', voiceChannelId: null },
];

test('convite lista só quem está fora da sessão, sem você', () => {
  assert.deepEqual(inviteCandidates(peers, ['eu', 'bia'], 'eu').map((peer) => peer.id), ['ana', 'caio', 'dani']);
});

test('cada canal conta quem receberia o convite', () => {
  const candidates = inviteCandidates(peers, ['eu', 'bia'], 'eu');
  assert.deepEqual(channelInviteCounts(['vc1', 'vc2', 'vc3'], candidates), { vc1: 1, vc2: 1, vc3: 0 });
});

test('resultado do convite em texto', () => {
  assert.equal(inviteResultLabel({ count: 3 }), 'Convite enviado para 3 pessoas');
  assert.equal(inviteResultLabel({ count: 1 }), 'Convite enviado para 1 pessoa');
  assert.equal(inviteResultLabel({ count: 0 }), 'Ninguém recebeu: quem você escolheu já está na sessão.');
  assert.equal(inviteResultLabel({ count: null, message: 'Espere alguns segundos para convidar de novo.' }), 'Espere alguns segundos para convidar de novo.');
});
