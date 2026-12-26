import { randomBytes } from 'node:crypto';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const DEFAULT_WEB_ORIGIN = 'https://telinha-do-botecao.vercel.app';

export function normalizeWebOrigin(value) {
  let raw = String(value || DEFAULT_WEB_ORIGIN).trim();
  while (raw.endsWith('/')) raw = raw.slice(0, -1);
  if (!raw.startsWith('https://') || raw.split('').some((char) => char.charCodeAt(0) <= 32)) return DEFAULT_WEB_ORIGIN;
  return raw;
}

export function generateRoomCode(rooms) {
  let code;
  do {
    code = Array.from(randomBytes(6), (byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join('');
  } while (rooms.has(code));
  return code;
}

export function roomForVoice(rooms, voiceChannelId, guildId = null) {
  if (!voiceChannelId) return null;
  for (const room of rooms.values()) {
    if (room.voiceChannelId === voiceChannelId && (!guildId || room.guildId === guildId)) return room;
  }
  return null;
}

export function ensureVoiceRoom(rooms, voiceChannelId, guildId) {
  const existing = roomForVoice(rooms, voiceChannelId, guildId);
  if (existing) return { room: existing, created: false };
  const code = generateRoomCode(rooms);
  const room = {
    code,
    password: null,
    peers: new Map(),
    createdAt: Date.now(),
    history: [],
    emptySince: null,
    cleanupTimer: null,
    voiceChannelId,
    guildId,
    discordPrivate: false,
    discordRestricted: true,
    discordHoldTimer: null,
    streamPreviews: new Map(),
  };
  rooms.set(code, room);
  return { room, created: true };
}

export function restoreVoiceRoom(rooms, code, voiceChannelId, guildId) {
  if (!/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/.test(code)) return null;
  const existing = rooms.get(code);
  if (existing) return existing;
  const room = {
    code,
    password: null,
    peers: new Map(),
    createdAt: Date.now(),
    history: [],
    emptySince: null,
    cleanupTimer: null,
    voiceChannelId,
    guildId,
    discordPrivate: false,
    discordRestricted: true,
    discordHoldTimer: null,
    streamPreviews: new Map(),
  };
  rooms.set(code, room);
  return room;
}

/**
 * Dá um prazo à sala vazia. Não mexe em sala com gente, já com prazo ou já em limpeza. Só apaga a
 * própria sala: outra pode ter nascido com o mesmo código, que é fixo por canal.
 */
export function holdEmptyRoom(rooms, room, ms, onReleased = () => {}) {
  if (!room || room.discordHoldTimer || room.cleanupTimer || room.peers.size > 0) return;
  room.discordHoldTimer = setTimeout(() => {
    room.discordHoldTimer = null;
    if (room.peers.size > 0 || rooms.get(room.code) !== room) return;
    rooms.delete(room.code);
    onReleased();
  }, ms);
  room.discordHoldTimer.unref?.();
}

export function cancelRoomHold(room) {
  if (!room?.discordHoldTimer) return;
  clearTimeout(room.discordHoldTimer);
  room.discordHoldTimer = null;
}
