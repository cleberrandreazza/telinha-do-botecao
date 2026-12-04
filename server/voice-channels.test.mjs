import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AWAY_CHANNEL_NAME,
  canWatchStream,
  channelHistory,
  claimVoiceHold,
  aloneInVoiceChannel,
  createVoiceChannel,
  deleteChannelIfEmpty,
  emptyVoiceChannelNamed,
  ensureAwayChannel,
  ensurePartyChannel,
  expireVoiceHolds,
  releasePartyChannel,
  holdVoiceSeat,
  listChannels,
  movePeerToChannel,
  adoptChannelOwnership,
  peerOwnsChannel,
  peerOwnsRoom,
  renameVoiceChannel,
} from './voice-channels.mjs';

function roomWith(...peers) {
  const room = { peers: new Map() };
  for (const peer of peers) room.peers.set(peer.id, peer);
  return room;
}

test('a sala começa sem canal e o de voz continua vazio para voltar ao mesmo', () => {
  const ana = { id: 'a', voiceChannelId: null };
  const bia = { id: 'b', voiceChannelId: null };
  const room = roomWith(ana, bia);
  assert.deepEqual(listChannels(room), []);

  const created = createVoiceChannel(room, { name: '  Resenha  ' });
  assert.equal(created.name, 'Resenha');
  movePeerToChannel(room, ana, created.id);
  movePeerToChannel(room, bia, created.id);
  assert.equal(listChannels(room).length, 1);

  movePeerToChannel(room, ana, null);
  assert.equal(listChannels(room).length, 1);
  assert.equal(bia.voiceChannelId, created.id);

  movePeerToChannel(room, bia, null);
  assert.equal(listChannels(room).length, 1);
  assert.equal(listChannels(room)[0]?.id, created.id);
  assert.equal(emptyVoiceChannelNamed(room, 'Resenha')?.id, created.id);
  assert.equal(aloneInVoiceChannel(room, ana), false);
  movePeerToChannel(room, ana, created.id);
  assert.equal(ana.voiceChannelId, created.id);
  assert.equal(aloneInVoiceChannel(room, ana), true);
  assert.equal(emptyVoiceChannelNamed(room, 'Resenha'), null);
});

test('canal de watch party só acaba quando esvazia', () => {
  const ana = { id: 'a', voiceChannelId: null };
  const bia = { id: 'b', voiceChannelId: null };
  const room = roomWith(ana, bia);
  const first = ensurePartyChannel(room, ana, 'pt1', '  Odisseia  ');
  const again = ensurePartyChannel(room, bia, 'pt1', 'Outro nome');
  assert.equal(again.id, first.id);
  assert.equal(first.name, 'Odisseia');
  assert.equal(first.kind, 'party');

  movePeerToChannel(room, ana, null);
  assert.equal(listChannels(room)[0]?.id, first.id);
  movePeerToChannel(room, bia, null);
  assert.deepEqual(listChannels(room), []);
});

test('encerrar o evento devolve o canal para um canal de voz comum', () => {
  const ana = { id: 'a', voiceChannelId: null };
  const room = roomWith(ana);
  const channel = ensurePartyChannel(room, ana, 'pt1', 'Portal');
  room.voiceHolds = new Map([[
    'client-ana',
    { channel: { id: channel.id, name: channel.name, kind: 'party', partyId: 'pt1' }, until: 10_000 },
  ]]);

  const released = releasePartyChannel(room, 'pt1');
  assert.equal(released?.id, channel.id);
  assert.equal(channel.kind, 'voice');
  assert.equal(channel.partyId, null);
  assert.equal(ana.voiceChannelId, channel.id);
  const listed = listChannels(room)[0];
  assert.equal(listed?.kind, 'voice');
  assert.equal(listed?.partyId, undefined);
  assert.equal(room.voiceHolds.get('client-ana').channel.kind, 'voice');
  assert.equal(releasePartyChannel(room, 'pt1'), null);
  assert.equal(releasePartyChannel(room, 'outra'), null);
});

test('ausente é um canal só e some quando o último sai', () => {
  const ana = { id: 'a', voiceChannelId: null };
  const bia = { id: 'b', voiceChannelId: null };
  const room = roomWith(ana, bia);
  const away = ensureAwayChannel(room, ana);
  const same = ensureAwayChannel(room, bia);
  assert.equal(same.id, away.id);
  assert.equal(away.name, AWAY_CHANNEL_NAME);
  assert.equal(listChannels(room).length, 1);

  movePeerToChannel(room, ana, null);
  movePeerToChannel(room, bia, null);
  assert.equal(deleteChannelIfEmpty(room, away.id), false);
  assert.deepEqual(listChannels(room), []);
});

test('chat e vídeo de audiência canal ficam no mesmo canal', () => {
  const history = [
    { id: '1', text: 'sala antiga' },
    { id: '2', text: 'no canal', channelId: 'vc1' },
    { id: '3', text: 'outro', channelId: 'vc2' },
  ];
  assert.deepEqual(channelHistory(history, null), []);
  assert.deepEqual(channelHistory(history, 'vc1').map((entry) => entry.id), ['2']);

  const sharer = { voiceChannelId: 'vc1', streamAudience: 'channel' };
  assert.equal(canWatchStream(sharer, { voiceChannelId: 'vc1' }), true);
  assert.equal(canWatchStream(sharer, { voiceChannelId: 'vc2' }), false);
  assert.equal(canWatchStream(sharer, { voiceChannelId: null }), false);
  assert.equal(canWatchStream({ voiceChannelId: 'vc1', streamAudience: 'room' }, { voiceChannelId: null }), true);
});

test('atualizar a página guarda o canal e devolve a pessoa ao mesmo lugar', () => {
  const ana = { id: 'a', clientId: 'client-ana', presenceKey: 'client-ana', voiceChannelId: null };
  const room = roomWith(ana);
  const channel = createVoiceChannel(room, { name: 'Mesa do Botecão' });
  movePeerToChannel(room, ana, channel.id);

  const now = 1_000;
  holdVoiceSeat(room, ana, now, 30_000);
  ana.voiceChannelId = null;
  room.peers.delete(ana.id);
  assert.equal(deleteChannelIfEmpty(room, channel.id, now), false);
  assert.equal(listChannels(room)[0]?.name, 'Mesa do Botecão');

  const returned = { id: 'a2', clientId: 'client-ana', presenceKey: 'client-ana', voiceChannelId: null };
  room.peers.set(returned.id, returned);
  const restored = claimVoiceHold(room, returned, now + 1_000);
  assert.equal(restored.id, channel.id);
  assert.equal(returned.voiceChannelId, channel.id);
  assert.equal(deleteChannelIfEmpty(room, channel.id, now + 1_000), false);
});

test('reserva vencida não apaga o canal de voz vazio', () => {
  const ana = { id: 'a', presenceKey: 'client-ana', voiceChannelId: null };
  const room = roomWith(ana);
  const channel = createVoiceChannel(room, { name: 'Varanda' });
  movePeerToChannel(room, ana, channel.id);
  holdVoiceSeat(room, ana, 1_000, 30_000);
  ana.voiceChannelId = null;
  room.peers.delete(ana.id);

  assert.deepEqual(expireVoiceHolds(room, 1_000 + 30_000), []);
  assert.equal(listChannels(room)[0]?.id, channel.id);
  assert.equal(emptyVoiceChannelNamed(room, 'Varanda')?.id, channel.id);
});

test('só quem criou a sala é dono, e continua depois de atualizar a página', () => {
  const ana = { id: 'a', clientId: 'client-ana' };
  const bia = { id: 'b', clientId: 'client-bia' };
  const room = roomWith(ana, bia);
  room.ownerId = ana.id;
  room.ownerClientId = ana.clientId;
  assert.equal(peerOwnsRoom(room, bia), false);
  assert.equal(peerOwnsRoom(room, ana), true);
  const refreshed = { id: 'a2', clientId: 'client-ana' };
  assert.equal(peerOwnsRoom(room, refreshed), true);
  assert.equal(room.ownerId, 'a2');
  assert.equal(peerOwnsRoom({ ownerId: 'a', ownerClientId: '' }, { id: 'x', clientId: '' }), false);
});

test('só quem criou o canal renomeia, e continua depois de atualizar a página', () => {
  const ana = { id: 'a', clientId: 'client-ana', voiceChannelId: null };
  const bia = { id: 'b', clientId: 'client-bia', voiceChannelId: null };
  const room = roomWith(ana, bia);
  const channel = createVoiceChannel(room, {
    name: 'Canal da Ana',
    ownerId: ana.id,
    ownerClientId: ana.clientId,
  });
  assert.equal(peerOwnsChannel(channel, ana), true);
  assert.equal(peerOwnsChannel(channel, bia), false);
  const refreshed = { id: 'a2', clientId: 'client-ana', voiceChannelId: null };
  assert.equal(peerOwnsChannel(channel, refreshed), true);
  assert.equal(channel.ownerId, 'a2');
  adoptChannelOwnership(room, refreshed);
  assert.equal(listChannels(room).find((item) => item.id === channel.id)?.ownerId, 'a2');
  assert.equal(peerOwnsChannel(room.voiceChannels.get(channel.id), bia), false);
});

test('renomear canal troca o nome e não mexe em Ausente', () => {
  const ana = { id: 'a', voiceChannelId: null };
  const room = roomWith(ana);
  const channel = createVoiceChannel(room, { name: 'Mesa' });
  assert.equal(renameVoiceChannel(room, channel.id, '  Varanda  ')?.name, 'Varanda');
  assert.equal(renameVoiceChannel(room, channel.id, '   '), null);
  assert.equal(channel.name, 'Varanda');
  const away = ensureAwayChannel(room, ana);
  assert.equal(renameVoiceChannel(room, away.id, 'Outro'), null);
  assert.equal(away.name, AWAY_CHANNEL_NAME);
});

test('nome vazio não cria canal', () => {
  const room = roomWith({ id: 'a' });
  assert.equal(createVoiceChannel(room, { name: '   ' }), null);
  assert.deepEqual(listChannels(room), []);
});
