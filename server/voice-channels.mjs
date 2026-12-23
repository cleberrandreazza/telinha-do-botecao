/** Canais de voz da sala. Não há canal fixo. Voz e Ausente somem quando esvaziam (respeitando a vaga de quem está reconectando); o de watch party só some quando o evento é encerrado. */

import { banRemainingMs } from './moderation.mjs';
import { partyKickWaitMs } from './party.mjs';

export const MAX_VOICE_CHANNELS = 20;
export const MAX_VOICE_CHANNEL_NAME = 32;

export function sanitizeChannelName(name) {
  if (typeof name !== 'string') return '';
  return name.replace(/\s+/g, ' ').trim().slice(0, MAX_VOICE_CHANNEL_NAME);
}

export function ensureVoiceRoom(room) {
  if (!room.voiceChannels) room.voiceChannels = new Map();
  if (!room.nextVoiceChannelId) room.nextVoiceChannelId = 1;
}

export function listChannels(room) {
  ensureVoiceRoom(room);
  return [...room.voiceChannels.values()].map((channel) => ({
    id: channel.id,
    name: channel.name,
    kind: channel.kind,
    ...(channel.partyId ? { partyId: channel.partyId } : {}),
    ...(channel.ownerId ? { ownerId: channel.ownerId } : {}),
  }));
}

function membersOf(room, channelId) {
  const ids = [];
  for (const peer of room.peers.values()) {
    if (peer.encoder) continue;
    if ((peer.voiceChannelId || null) === channelId) ids.push(peer.id);
  }
  return ids;
}

function activeHolds(room, channelId, now) {
  if (!room.voiceHolds) return 0;
  let count = 0;
  for (const hold of room.voiceHolds.values()) {
    if (hold.until <= now) continue;
    if (hold.channel.id === channelId) count += 1;
  }
  return count;
}

export function createVoiceChannel(room, { name, kind = 'voice', partyId = null, ownerId = null, ownerClientId = null }) {
  ensureVoiceRoom(room);
  const clean = sanitizeChannelName(name);
  if (!clean) return null;
  if (room.voiceChannels.size >= MAX_VOICE_CHANNELS) return null;
  const channel = {
    id: `vc${room.nextVoiceChannelId++}`,
    name: clean,
    kind: kind === 'party' || kind === 'away' ? kind : 'voice',
    partyId: partyId || null,
    ownerId: ownerId || null,
    ownerClientId: ownerClientId || null,
  };
  room.voiceChannels.set(channel.id, channel);
  return channel;
}

export function findChannelByKind(room, kind, partyId = null) {
  ensureVoiceRoom(room);
  for (const channel of room.voiceChannels.values()) {
    if (channel.kind !== kind) continue;
    if (partyId && channel.partyId !== partyId) continue;
    return channel;
  }
  return null;
}

/**
 * Reserva o canal de quem atualizou a página. O peer some na hora, mas o
 * canal continua até o prazo, para o mesmo navegador voltar ao mesmo lugar.
 */
export function holdVoiceSeat(room, peer, now, graceMs) {
  ensureVoiceRoom(room);
  const channelId = peer.voiceChannelId || null;
  const channel = channelId ? room.voiceChannels.get(channelId) : null;
  const key = peer.presenceKey || peer.clientId || '';
  if (!channel || !key) return null;
  if (!room.voiceHolds) room.voiceHolds = new Map();
  const hold = {
    channel: {
      id: channel.id,
      name: channel.name,
      kind: channel.kind,
      partyId: channel.partyId || null,
      ownerId: channel.ownerId || null,
      ownerClientId: channel.ownerClientId || null,
    },
    until: now + graceMs,
  };
  room.voiceHolds.set(key, hold);
  return hold;
}

/** Devolve a pessoa ao canal reservado. Recria o canal se ele ainda estava só na reserva. */
export function claimVoiceHold(room, peer, now = Date.now()) {
  ensureVoiceRoom(room);
  const key = peer.presenceKey || peer.clientId || '';
  const hold = key && room.voiceHolds ? room.voiceHolds.get(key) : null;
  if (room.voiceHolds && key) room.voiceHolds.delete(key);
  if (!hold || hold.until <= now) return null;
  let channel = room.voiceChannels.get(hold.channel.id);
  if (!channel) {
    channel = { ...hold.channel };
    room.voiceChannels.set(channel.id, channel);
    const numeric = Number(String(channel.id).replace(/\D/g, ''));
    if (Number.isFinite(numeric) && numeric >= room.nextVoiceChannelId) room.nextVoiceChannelId = numeric + 1;
  }
  peer.voiceChannelId = channel.id;
  return channel;
}

/** Acabou o prazo: tira a reserva e apaga o canal se ninguém voltou. */
export function expireVoiceHolds(room, now = Date.now()) {
  if (!room.voiceHolds) return [];
  const removed = [];
  for (const [key, hold] of room.voiceHolds) {
    if (hold.until > now) continue;
    room.voiceHolds.delete(key);
    if (deleteChannelIfEmpty(room, hold.channel.id, now)) removed.push(hold.channel.id);
  }
  return removed;
}

/** Canal de voz com esse nome e sem ninguém. Criar de novo volta para ele. */
export function emptyVoiceChannelNamed(room, name) {
  ensureVoiceRoom(room);
  const clean = sanitizeChannelName(name);
  if (!clean) return null;
  for (const channel of room.voiceChannels.values()) {
    if (channel.kind !== 'voice' || channel.name !== clean) continue;
    if (membersOf(room, channel.id).length === 0) return channel;
  }
  return null;
}

/** Já está sozinho num canal de voz: outro canal novo seria o mesmo lugar. */
export function aloneInVoiceChannel(room, peer) {
  ensureVoiceRoom(room);
  const channelId = peer?.voiceChannelId || null;
  if (!channelId) return false;
  const channel = room.voiceChannels.get(channelId);
  if (!channel || channel.kind !== 'voice') return false;
  const members = membersOf(room, channelId);
  return members.length === 0 || (members.length === 1 && members[0] === peer.id);
}

/** Tira canal de voz e Ausente quando ninguém mais está neles nem tem vaga guardada. Watch party fica até o evento acabar. */
export function deleteChannelIfEmpty(room, channelId, now = Date.now()) {
  if (!channelId) return false;
  ensureVoiceRoom(room);
  const channel = room.voiceChannels.get(channelId);
  if (!channel || channel.kind === 'party') return false;
  if (membersOf(room, channelId).length > 0) return false;
  if (activeHolds(room, channelId, now) > 0) return false;
  room.voiceChannels.delete(channelId);
  return true;
}

/**
 * Entra no canal, ou em nenhum quando `channelId` é nulo ou não existe.
 * O canal anterior some se este peer era o último.
 */
/** Quem criou este canal. O clientId segura o dono quando a página é atualizada. */
export function peerOwnsChannel(channel, peer) {
  if (!channel || !peer || channel.kind === 'away') return false;
  if (channel.ownerId && peer.id === channel.ownerId) return true;
  if (channel.ownerClientId && peer.clientId && peer.clientId === channel.ownerClientId) {
    channel.ownerId = peer.id;
    return true;
  }
  return false;
}

/** Atualiza o id do dono depois do F5, antes de enviar a lista. */
export function adoptChannelOwnership(room, peer) {
  ensureVoiceRoom(room);
  for (const channel of room.voiceChannels.values()) peerOwnsChannel(channel, peer);
}

/** Quem criou a sala. O clientId segura isso quando a página é atualizada e o peer ganha outro id. */
export function peerOwnsRoom(room, peer) {
  if (!room || !peer) return false;
  if (room.ownerId && peer.id === room.ownerId) return true;
  if (room.ownerClientId && peer.clientId && peer.clientId === room.ownerClientId) {
    room.ownerId = peer.id;
    return true;
  }
  return false;
}

/** Troca o nome de um canal de voz. Evento e Ausente não mudam. */
export function renameVoiceChannel(room, channelId, name) {
  ensureVoiceRoom(room);
  const channel = room.voiceChannels.get(channelId);
  if (!channel || channel.kind === 'away' || channel.kind === 'party') return null;
  const clean = sanitizeChannelName(name);
  if (!clean) return null;
  channel.name = clean;
  if (room.voiceHolds) {
    for (const hold of room.voiceHolds.values()) {
      if (hold.channel?.id !== channel.id) continue;
      hold.channel.name = clean;
    }
  }
  return channel;
}

export function movePeerToChannel(room, peer, channelId) {
  ensureVoiceRoom(room);
  const next = channelId && room.voiceChannels.has(channelId) ? channelId : null;
  const previous = peer.voiceChannelId || null;
  if (previous === next) return { moved: false, channelId: next, removedChannelId: null };
  if (next && partyVoiceBlocked(room, peer, next)) {
    return { moved: false, channelId: previous, removedChannelId: null, blocked: true };
  }
  peer.voiceChannelId = next;
  const removed = previous && deleteChannelIfEmpty(room, previous) ? previous : null;
  return { moved: true, channelId: next, removedChannelId: removed };
}

/** Expulso ou banido não entra no canal de voz da sessão. */
function partyVoiceBlocked(room, peer, channelId) {
  const channel = room.voiceChannels?.get(channelId);
  if (!channel || channel.kind !== 'party' || !channel.partyId) return false;
  const now = Date.now();
  const session = room.parties?.get(channel.partyId);
  if (session && partyKickWaitMs(session, peer, now) > 0) return true;
  return banRemainingMs(room.partyBans?.get(channel.partyId), peer, now) > 0;
}

/** Canal de voz de verdade. Ausente e quem está fora de canal não contam. */
export function peerVoiceRoom(room, peer) {
  const id = peer?.voiceChannelId || null;
  if (!id) return null;
  ensureVoiceRoom(room);
  const channel = room.voiceChannels.get(id);
  if (!channel || channel.kind === 'away') return null;
  return channel;
}

/** Canal em que uma sessão "só o canal" aparece e aceita entrada. */
export function partyAudienceChannel(room, party) {
  if (!party || party.audience !== 'channel') return null;
  ensureVoiceRoom(room);
  if (party.channelId && room.voiceChannels.has(party.channelId)) {
    return room.voiceChannels.get(party.channelId);
  }
  return findChannelByKind(room, 'party', party.partyId);
}

export function ensurePartyChannel(room, peer, partyId, title, move = true) {
  let channel = findChannelByKind(room, 'party', partyId);
  if (!channel) {
    channel = createVoiceChannel(room, {
      name: sanitizeChannelName(title) || 'Watch party',
      kind: 'party',
      partyId,
      ownerId: peer?.id || null,
      ownerClientId: peer?.clientId || null,
    });
  }
  if (!channel) return null;
  // Sem "Iniciar agora" o canal existe, mas quem criou continua onde estava.
  if (move !== false) movePeerToChannel(room, peer, channel.id);
  return channel;
}

/** O canal da watch party ganha o título do que está tocando. Devolve o canal só se mudou. */
export function retitlePartyChannel(room, partyId, title) {
  if (!partyId) return null;
  ensureVoiceRoom(room);
  const channel = findChannelByKind(room, 'party', partyId);
  const clean = sanitizeChannelName(title);
  if (!channel || !clean || channel.name === clean) return null;
  channel.name = clean;
  if (room.voiceHolds) {
    for (const hold of room.voiceHolds.values()) {
      if (hold.channel?.id === channel.id) hold.channel.name = clean;
    }
  }
  return channel;
}

/** O evento acabou. O canal do evento sai da sala e quem estava nele fica sem canal. */
export function releasePartyChannel(room, partyId) {
  if (!partyId) return null;
  ensureVoiceRoom(room);
  const channel = findChannelByKind(room, 'party', partyId);
  if (!channel) return null;
  for (const peer of room.peers.values()) {
    if ((peer.voiceChannelId || null) === channel.id) peer.voiceChannelId = null;
  }
  if (room.voiceHolds) {
    for (const [key, hold] of room.voiceHolds) {
      if (hold.channel?.id === channel.id) room.voiceHolds.delete(key);
    }
  }
  room.voiceChannels.delete(channel.id);
  return channel;
}

/** Audiência `room` (ou ausente) libera a sala. `channel` exige o mesmo canal. */
export function canWatchStream(sharer, viewer) {
  if (!sharer || !viewer) return false;
  if (sharer.streamAudience !== 'channel') return true;
  const channel = sharer.voiceChannelId || null;
  return Boolean(channel) && channel === (viewer.voiceChannelId || null);
}

export function channelHistory(history, channelId) {
  if (!channelId || !Array.isArray(history)) return [];
  return history.filter((entry) => entry && entry.channelId === channelId);
}

/** Ids das lives que esta pessoa está assistindo (o último também fica em `watchingSharerId`). */
export function watchedSharerIds(peer) {
  const ids = new Set(peer?.watchingSharerIds instanceof Set ? peer.watchingSharerIds : []);
  if (peer?.watchingSharerId) ids.add(peer.watchingSharerId);
  return ids;
}

/** Marca mais uma live aberta. `watchingSharerId` continua sendo a última, para o restante da sala. */
export function rememberWatch(peer, sharerId) {
  if (!peer || !sharerId) return;
  if (!(peer.watchingSharerIds instanceof Set)) peer.watchingSharerIds = new Set();
  peer.watchingSharerIds.add(sharerId);
  peer.watchingSharerId = sharerId;
}

/** Tira uma live da lista. Se era a última anunciada, assume outra que ainda está aberta. */
export function forgetWatch(peer, sharerId) {
  if (!peer) return;
  if (peer.watchingSharerIds instanceof Set) peer.watchingSharerIds.delete(sharerId);
  if (peer.watchingSharerId !== sharerId) return;
  const next = peer.watchingSharerIds instanceof Set ? peer.watchingSharerIds.values().next().value : undefined;
  peer.watchingSharerId = next ?? null;
}

/** A pessoa assiste alguma live de quem está neste canal. */
export function watchesChannel(peer, room, channelId) {
  if (!peer || !channelId || !room?.peers) return false;
  for (const sharerId of watchedSharerIds(peer)) {
    const sharer = room.peers.get(sharerId);
    if (sharer && (sharer.voiceChannelId || null) === channelId) return true;
  }
  return false;
}

/** Fio da live quando quem transmite não está num canal de voz. */
export function liveChatChannelId(sharerId) {
  return `live:${sharerId}`;
}

/** Fio do evento quando a sessão não tem canal de voz próprio. */
export function partyChatChannelId(partyId) {
  return `party:${partyId}`;
}

function prefixedId(channelId, prefix) {
  if (typeof channelId !== 'string' || !channelId.startsWith(prefix)) return null;
  const id = channelId.slice(prefix.length);
  return id || null;
}

function liveChatSharerId(channelId) {
  return prefixedId(channelId, 'live:');
}

function partyChatPartyId(channelId) {
  return prefixedId(channelId, 'party:');
}

function partiesOf(room, peerId) {
  if (!room?.parties || !peerId) return [];
  const found = [];
  for (const party of room.parties.values()) {
    if (Array.isArray(party.participants) && party.participants.includes(peerId)) found.push(party);
  }
  return found;
}

function inParty(peer, room, partyId) {
  const party = room?.parties?.get(partyId);
  return Boolean(party && peer?.id && party.participants?.includes(peer.id));
}

/** Participante do evento cujo canal de voz é este, mesmo sentado em outro lugar. */
function watchesPartyChannel(peer, room, channelId) {
  if (!channelId) return false;
  return partiesOf(room, peer?.id).some((party) => party.channelId === channelId);
}

/** Quem transmite e quem está assistindo essa live podem falar nesse fio. */
function canUseLiveChat(peer, sharerId) {
  if (!peer || !sharerId) return false;
  if (peer.id === sharerId) return true;
  return watchedSharerIds(peer).has(sharerId);
}

/**
 * Canal da mensagem. Sem pedido, é o chat geral da sala.
 * Um canal explícito diferente do assento só vale se a pessoa assiste uma live de lá.
 * `live:<id>` é o fio da transmissão sem canal de voz.
 * `party:<id>` é o fio do evento sem canal de voz. O canal do evento também vale para quem participa e não está sentado nele.
 * Outro canal de voz só vale para quem está sentado nele. Pedido inválido não cai no assento: a mensagem é descartada.
 */
export const ROOM_CHAT_CHANNEL = 'room';

export function resolveChatChannel(peer, room, requested) {
  const asked = typeof requested === 'string' ? requested.trim() : '';
  const liveSharer = liveChatSharerId(asked);
  if (liveSharer) return canUseLiveChat(peer, liveSharer) ? asked : null;
  const partyId = partyChatPartyId(asked);
  if (partyId) return inParty(peer, room, partyId) ? asked : null;
  if (!asked || asked === ROOM_CHAT_CHANNEL) return ROOM_CHAT_CHANNEL;
  const askedChannel = room?.voiceChannels?.get?.(asked);
  if (!askedChannel || askedChannel.kind === 'away') return null;
  if (peer?.voiceChannelId === asked) return asked;
  if (watchesChannel(peer, room, asked) || watchesPartyChannel(peer, room, asked)) return asked;
  return null;
}

/** Quem recebe o chat deste canal: quem está sentado e quem assiste uma live de lá. */
export function chatRecipientIds(room, channelId) {
  if (!channelId || !room?.peers) return [];
  if (channelId === ROOM_CHAT_CHANNEL) {
    return [...room.peers.values()].filter((other) => !other.encoder).map((other) => other.id);
  }
  const liveSharer = liveChatSharerId(channelId);
  if (liveSharer) {
    const ids = [];
    for (const other of room.peers.values()) {
      if (other.encoder) continue;
      if (canUseLiveChat(other, liveSharer)) ids.push(other.id);
    }
    return ids;
  }
  const partyId = partyChatPartyId(channelId);
  if (partyId) {
    const ids = [];
    for (const other of room.peers.values()) {
      if (other.encoder) continue;
      if (inParty(other, room, partyId)) ids.push(other.id);
    }
    return ids;
  }
  const ids = [];
  for (const other of room.peers.values()) {
    if (other.encoder) continue;
    if ((other.voiceChannelId || null) === channelId || watchesChannel(other, room, channelId) || watchesPartyChannel(other, room, channelId)) {
      ids.push(other.id);
    }
  }
  return ids;
}
