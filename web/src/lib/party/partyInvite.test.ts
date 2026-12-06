import assert from 'node:assert/strict';
import { test } from 'node:test';
import { channelInviteCounts, inviteCandidates, inviteResultLabel } from './partyInvite.ts';
import { isPartyStaff } from './partySteer.ts';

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

test('quem já está na sessão, foi expulso ou não vê o canal fica de fora', () => {
  const now = 5_000;
  const room = [
    { id: 'eu', voiceChannelId: 'vc-filme' },
    { id: 'dentro', voiceChannelId: 'vc-filme' },
    { id: 'ana', voiceChannelId: 'vc-filme' },
    { id: 'caio', voiceChannelId: 'vc-geral' },
    { id: 'ausente', voiceChannelId: 'vc-away' },
    { id: 'expulso', voiceChannelId: 'vc-filme' },
    { id: 'banido', voiceChannelId: 'vc-filme' },
    { id: 'host', voiceChannelId: 'vc-geral' },
  ];
  const channels = [
    { id: 'vc-filme', kind: 'party', partyId: 'pt' },
    { id: 'vc-geral', kind: 'voice' },
    { id: 'vc-away', kind: 'away' },
  ];
  const ids = inviteCandidates(room, ['eu', 'dentro'], 'eu', {
    partyId: 'pt',
    audience: 'channel',
    channelId: 'vc-filme',
    createdById: 'host',
    kicks: [
      { peerId: 'expulso', until: now + 1_000 },
      { peerId: 'banido', until: null },
    ],
    channels,
    now,
  }).map((peer) => peer.id);
  assert.deepEqual(ids, ['ana', 'host']);
});

test('ausente continua na lista quando a sessão é da sala', () => {
  const ids = inviteCandidates(
    [{ id: 'eu', voiceChannelId: 'vc1' }, { id: 'lia', voiceChannelId: 'vc-away' }],
    ['eu'],
    'eu',
    { partyId: 'pt', audience: 'room', createdById: 'eu', channels: [{ id: 'vc-away', kind: 'away' }] },
  ).map((peer) => peer.id);
  assert.deepEqual(ids, ['lia']);
});

test('quem não é anfitrião nem administrador não convida', () => {
  const session = { createdById: 'host', admins: [{ peerId: 'mod' }] };
  assert.equal(isPartyStaff(session, 'host'), true);
  assert.equal(isPartyStaff(session, 'mod'), true);
  assert.equal(isPartyStaff(session, 'view'), false);
  assert.equal(isPartyStaff(session, ''), false);
});

test('resultado do convite em texto', () => {
  assert.equal(inviteResultLabel({ count: 3 }), 'Convite enviado para 3 pessoas');
  assert.equal(inviteResultLabel({ count: 1 }), 'Convite enviado para 1 pessoa');
  assert.equal(inviteResultLabel({ count: 0 }), 'Ninguém recebeu: quem você escolheu já está na sessão.');
  assert.equal(inviteResultLabel({ count: null, message: 'Espere alguns segundos para convidar de novo.' }), 'Espere alguns segundos para convidar de novo.');
});
