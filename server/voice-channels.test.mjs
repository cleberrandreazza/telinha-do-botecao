import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  canWatchStream,
  channelHistory,
  claimVoiceHold,
  aloneInVoiceChannel,
  createVoiceChannel,
  deleteChannelIfEmpty,
  emptyVoiceChannelNamed,
  ensurePartyChannel,
  retitlePartyChannel,
  partyAudienceChannel,
  peerVoiceRoom,
  expireVoiceHolds,
  releasePartyChannel,
  holdVoiceSeat,
  listChannels,
  liveChatChannelId,
  partyChatChannelId,
  movePeerToChannel,
  chatRecipientIds,
  rememberWatch,
  resolveChatChannel,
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

test('a sala começa sem canal e o de voz some quando o último sai', () => {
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
  assert.deepEqual(listChannels(room), []);
  assert.equal(emptyVoiceChannelNamed(room, 'Resenha'), null);
});

test('canal de watch party continua vazio e só some quando o evento acaba', () => {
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
  assert.equal(listChannels(room)[0]?.id, first.id);
  assert.equal(deleteChannelIfEmpty(room, first.id), false);
});

test('encerrar o evento remove o canal', () => {
  const ana = { id: 'a', voiceChannelId: null };
  const room = roomWith(ana);
  const channel = ensurePartyChannel(room, ana, 'pt1', 'Portal');
  room.voiceHolds = new Map([[
    'client-ana',
    { channel: { id: channel.id, name: channel.name, kind: 'party', partyId: 'pt1' }, until: 10_000 },
  ]]);

  const released = releasePartyChannel(room, 'pt1');
  assert.equal(released?.id, channel.id);
  assert.equal(ana.voiceChannelId, null);
  assert.deepEqual(listChannels(room), []);
  assert.equal(room.voiceHolds.has('client-ana'), false);
  assert.equal(releasePartyChannel(room, 'pt1'), null);
  assert.equal(releasePartyChannel(room, 'outra'), null);
});

test('canal do evento pode nascer sem puxar quem criou', () => {
  const ana = { id: 'a', voiceChannelId: 'vc-geral' };
  const room = roomWith(ana);
  const channel = ensurePartyChannel(room, ana, 'pt1', 'Lista', false);
  assert.equal(channel?.kind, 'party');
  assert.equal(ana.voiceChannelId, 'vc-geral');
  assert.equal(listChannels(room).some((item) => item.id === channel.id), true);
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

test('canal de voz vazio espera a reserva de quem reconecta e some quando ela vence', () => {
  const ana = { id: 'a', presenceKey: 'client-ana', voiceChannelId: null };
  const room = roomWith(ana);
  const channel = createVoiceChannel(room, { name: 'Varanda' });
  movePeerToChannel(room, ana, channel.id);
  holdVoiceSeat(room, ana, 1_000, 30_000);
  ana.voiceChannelId = null;
  room.peers.delete(ana.id);

  assert.deepEqual(expireVoiceHolds(room, 1_000 + 29_000), []);
  assert.equal(listChannels(room)[0]?.id, channel.id);
  assert.deepEqual(expireVoiceHolds(room, 1_000 + 30_000), [channel.id]);
  assert.deepEqual(listChannels(room), []);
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

test('renomear canal troca o nome e não mexe no canal do evento', () => {
  const ana = { id: 'a', voiceChannelId: null };
  const room = roomWith(ana);
  const channel = createVoiceChannel(room, { name: 'Mesa' });
  assert.equal(renameVoiceChannel(room, channel.id, '  Varanda  ')?.name, 'Varanda');
  assert.equal(renameVoiceChannel(room, channel.id, '   '), null);
  assert.equal(channel.name, 'Varanda');
  const event = ensurePartyChannel(room, ana, 'pt1', 'Odisseia');
  assert.equal(renameVoiceChannel(room, event.id, 'Outro filme'), null);
  assert.equal(event.name, 'Odisseia');
});

test('chat da live segue o canal de quem transmite sem tirar a pessoa do assento', () => {
  const sharer = { id: 's', voiceChannelId: null };
  const viewer = { id: 'v', voiceChannelId: null };
  const seated = { id: 'o', voiceChannelId: null };
  const room = roomWith(sharer, viewer, seated);
  const channel = createVoiceChannel(room, { name: 'Geral' });
  movePeerToChannel(room, sharer, channel.id);
  movePeerToChannel(room, seated, channel.id);
  rememberWatch(viewer, sharer.id);

  assert.equal(resolveChatChannel(viewer, room, channel.id), channel.id);
  assert.equal(resolveChatChannel(viewer, room, 'canal-que-nao-existe'), null);
  assert.equal(resolveChatChannel(seated, room, null), 'room');
  assert.equal(resolveChatChannel(seated, room, channel.id), channel.id);
  assert.equal(resolveChatChannel({ id: 'x', voiceChannelId: null }, room, channel.id), null);
  assert.deepEqual(chatRecipientIds(room, channel.id).sort(), ['o', 's', 'v']);
});

test('live sem canal de voz tem fio próprio para quem assiste e para quem transmite', () => {
  const sharer = { id: 'bia', voiceChannelId: null };
  const viewer = { id: 'v', voiceChannelId: null };
  const outsider = { id: 'o', voiceChannelId: null };
  const room = roomWith(sharer, viewer, outsider);
  rememberWatch(viewer, sharer.id);
  const thread = liveChatChannelId(sharer.id);

  assert.equal(resolveChatChannel(viewer, room, thread), thread);
  assert.equal(resolveChatChannel(sharer, room, thread), thread);
  assert.equal(resolveChatChannel(outsider, room, thread), null);
  assert.deepEqual(chatRecipientIds(room, thread).sort(), ['bia', 'v']);
});

test('participante do evento conversa no fio do evento mesmo fora de um canal', () => {
  const viewer = { id: 'v', voiceChannelId: null };
  const outsider = { id: 'o', voiceChannelId: null };
  const room = roomWith(viewer, outsider);
  const channel = createVoiceChannel(room, { name: 'Duna' });
  room.parties = new Map([
    ['pt1', { partyId: 'pt1', channelId: channel.id, participants: ['v'] }],
  ]);

  assert.equal(resolveChatChannel(viewer, room, channel.id), channel.id);
  assert.equal(resolveChatChannel(outsider, room, channel.id), null);
  const thread = partyChatChannelId('pt1');
  assert.equal(resolveChatChannel(viewer, room, thread), thread);
  assert.equal(resolveChatChannel(outsider, room, thread), null);
  assert.deepEqual(chatRecipientIds(room, channel.id), ['v']);
  assert.deepEqual(chatRecipientIds(room, thread), ['v']);
  const geral = createVoiceChannel(room, { name: 'Geral' });
  assert.equal(resolveChatChannel(viewer, room, geral.id), null);
  viewer.voiceChannelId = geral.id;
  assert.equal(resolveChatChannel(viewer, room, geral.id), geral.id);
  assert.equal(resolveChatChannel(viewer, room, channel.id), channel.id);
});

test('nome vazio não cria canal', () => {
  const room = roomWith({ id: 'a' });
  assert.equal(createVoiceChannel(room, { name: '   ' }), null);
  assert.deepEqual(listChannels(room), []);
});

test('quem já está num canal não precisa de canal novo para a sessão só do canal', () => {
  const ana = { id: 'a', voiceChannelId: null };
  const room = roomWith(ana);
  const voice = createVoiceChannel(room, { name: 'Mesa' });
  movePeerToChannel(room, ana, voice.id);
  assert.equal(peerVoiceRoom(room, ana)?.id, voice.id);
  const party = { partyId: 'pt1', audience: 'channel', channelId: voice.id };
  assert.equal(partyAudienceChannel(room, party)?.id, voice.id);
  assert.equal(partyAudienceChannel(room, { partyId: 'pt1', audience: 'room', channelId: voice.id }), null);
});

test('canal da watch party acompanha o título do item que entrou da fila', () => {
  const ana = { id: 'a', voiceChannelId: null };
  const room = roomWith(ana);
  const channel = ensurePartyChannel(room, ana, 'pt1', 'Filme A');
  room.voiceHolds = new Map([[
    'client-ana',
    { channel: { id: channel.id, name: channel.name, kind: 'party', partyId: 'pt1' }, until: 10_000 },
  ]]);
  assert.equal(retitlePartyChannel(room, 'pt1', '  Filme B  ')?.name, 'Filme B');
  assert.equal(channel.name, 'Filme B');
  assert.equal(room.voiceHolds.get('client-ana').channel.name, 'Filme B');
  // Mesmo nome, título vazio ou sessão sem canal: nada muda.
  assert.equal(retitlePartyChannel(room, 'pt1', 'Filme B'), null);
  assert.equal(retitlePartyChannel(room, 'pt1', '   '), null);
  assert.equal(retitlePartyChannel(room, 'outra', 'X'), null);
});
