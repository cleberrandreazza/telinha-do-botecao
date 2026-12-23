import { createHmac, randomBytes } from 'node:crypto';
import { readAvatarUrl } from './relay-protocol.mjs';

const NAME_LIMIT = 30;

function cleanName(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, NAME_LIMIT);
}

/**
 * Sala do Discord usa o nome da conta. Sem ele, vale o apelido enviado
 * pelo cliente. Os dois vazios viram Anônimo.
 */
export function roomNickname(clientNickname, discordUsername) {
  return cleanName(discordUsername) || cleanName(clientNickname) || 'Anônimo';
}

/** Foto pública do Discord. Sem hash, cai no avatar padrão da conta. */
export function discordAvatarUrl(userId, avatarHash) {
  const id = String(userId || '');
  if (!/^\d{2,32}$/.test(id)) return '';
  const hash = String(avatarHash || '');
  if (/^(?:a_)?[a-fA-F0-9]{2,32}$/.test(hash)) {
    return `https://cdn.discordapp.com/avatars/${id}/${hash}.png?size=64`;
  }
  const index = Number((BigInt(id) >> 22n) % 6n);
  return `https://cdn.discordapp.com/embed/avatars/${index}.png`;
}

/**
 * Entrada na sala. Com a conta do Discord validada, nick e foto vêm dela, e ela
 * fica no peer para as próximas atualizações. Sem conta, vale o que o cliente enviou.
 */
export function assignProfile(peer, msg, discordProfile) {
  peer.discordProfile = discordProfile || null;
  peer.nickname = roomNickname(msg.nickname, discordProfile?.username);
  peer.avatarUrl = readAvatarUrl(discordProfile?.avatarUrl) || readAvatarUrl(msg.avatarUrl);
}

/** `update-profile`: o perfil local nunca sobrescreve o da conta do Discord. */
export function applyProfileUpdate(peer, msg, discordProfile = null) {
  const account = discordProfile || peer.discordProfile;
  if (account) {
    assignProfile(peer, msg, account);
    return;
  }
  if (typeof msg.nickname === 'string') peer.nickname = roomNickname(msg.nickname, null);
  if (msg.avatarUrl === null || msg.avatarUrl === '') {
    peer.avatarUrl = '';
  } else if (msg.avatarUrl !== undefined) {
    const nextAvatar = readAvatarUrl(msg.avatarUrl);
    if (nextAvatar) peer.avatarUrl = nextAvatar;
  }
}

/** clientId do navegador. Formato inesperado vira vazio e a chave cai no peer. */
export function readClientId(value) {
  if (typeof value !== 'string') return '';
  const id = value.trim().slice(0, 64);
  return /^[A-Za-z0-9_-]{8,64}$/.test(id) ? id : '';
}

const ALIAS_KEY = randomBytes(32);

/**
 * O clientId devolve o lugar de quem volta (dono da sala, conexão antiga). Quem lê o de outra
 * pessoa toma o lugar dela, então os outros recebem um apelido fixo que só serve para comparar.
 */
export function clientIdFor(entry, viewer) {
  if (!entry.clientId) return undefined;
  if (entry.from === viewer?.id || entry.clientId === viewer?.clientId) return entry.clientId;
  return createHmac('sha256', ALIAS_KEY).update(entry.clientId).digest('base64url').slice(0, 32);
}

/** O F5 muda o peerId. O clientId é o que continua igual. */
export function presenceKey({ clientId, peerId }) {
  return clientId || peerId;
}

export function presenceNoticeLabel(nickname, notice) {
  const name = cleanName(nickname) || 'Anônimo';
  return notice === 'leave' ? `${name} saiu` : `${name} entrou`;
}

export function appendRoomNotice(history, entry, limit = 50) {
  const notice = entry.notice === 'leave' ? 'leave' : 'join';
  const record = {
    id: entry.id,
    from: entry.from,
    nickname: cleanName(entry.nickname) || 'Anônimo',
    text: presenceNoticeLabel(entry.nickname, notice),
    ts: entry.ts,
    clientId: entry.clientId || null,
    notice,
  };
  history.push(record);
  if (history.length > limit) history.splice(0, history.length - limit);
  return record;
}

export function roomNoticePayload(entry, viewer) {
  const payload = {
    type: 'room-notice',
    id: entry.id,
    from: entry.from,
    nickname: entry.nickname,
    text: entry.text,
    ts: entry.ts,
    notice: entry.notice,
  };
  const clientId = clientIdFor(entry, viewer);
  if (clientId) payload.clientId = clientId;
  return payload;
}

/**
 * A saída entra no chat na hora. graceMs só existe para um teste segurar
 * o aviso e cancelar se a mesma pessoa voltar antes.
 */
export function createPresenceTracker({ graceMs = 0, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const pending = new Map();
  const slot = (roomCode, key) => `${roomCode}:${key}`;

  return {
    noteJoin(roomCode, key) {
      const waiting = pending.get(slot(roomCode, key));
      if (!waiting) return 'arrived';
      clearTimer(waiting.timer);
      pending.delete(slot(roomCode, key));
      return 'reconnect';
    },
    noteLeave(roomCode, key, commit) {
      const id = slot(roomCode, key);
      const previous = pending.get(id);
      if (previous) clearTimer(previous.timer);
      if (!(graceMs > 0)) {
        pending.delete(id);
        commit();
        return;
      }
      const timer = setTimer(() => {
        if (pending.get(id)?.timer !== timer) return;
        pending.delete(id);
        commit();
      }, graceMs);
      if (typeof timer?.unref === 'function') timer.unref();
      pending.set(id, { timer });
    },
    clearRoom(roomCode) {
      const prefix = `${roomCode}:`;
      for (const [id, waiting] of pending) {
        if (!id.startsWith(prefix)) continue;
        clearTimer(waiting.timer);
        pending.delete(id);
      }
    },
  };
}
