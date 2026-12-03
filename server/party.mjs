/**
 * Estado da watch party de uma sala. O servidor só guarda o último estado e o
 * repete: o vídeo em si nunca passa por aqui (arquivo local vai P2P entre a
 * sala, link direto cada um baixa da própria fonte).
 */

export const PARTY_MAX_TITLE = 120;
export const PARTY_MAX_URL = 2048;
export const PARTY_MAX_FILE_BYTES = 64 * 1024 * 1024 * 1024;
export const PARTY_MIN_PIECE = 64 * 1024;
export const PARTY_MAX_PIECE = 8 * 1024 * 1024;
export const PARTY_MAX_POSITION = 24 * 60 * 60;
/** Intervalo mínimo entre comandos do mesmo peer (anti-flood). */
export const PARTY_MIN_CONTROL_GAP_MS = 60;

const HEX64 = /^[0-9a-f]{64}$/;

function cleanText(value, max) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max) : '';
}

/** Valida a fonte enviada por um cliente. Devolve a fonte limpa ou null. */
export function sanitizePartySource(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const title = cleanText(raw.title, PARTY_MAX_TITLE);
  if (!title) return null;
  if (raw.kind === 'url') {
    const url = typeof raw.url === 'string' ? raw.url.trim() : '';
    if (!url || url.length > PARTY_MAX_URL) return null;
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      return null;
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return { kind: 'url', title, url: parsed.toString() };
  }
  if (raw.kind === 'file') {
    const size = Number(raw.size);
    const pieceSize = Number(raw.pieceSize);
    const mimeType = cleanText(raw.mimeType, 80) || 'video/mp4';
    const manifestHash = typeof raw.manifestHash === 'string' ? raw.manifestHash.toLowerCase() : '';
    if (!Number.isInteger(size) || size <= 0 || size > PARTY_MAX_FILE_BYTES) return null;
    if (!Number.isInteger(pieceSize) || pieceSize < PARTY_MIN_PIECE || pieceSize > PARTY_MAX_PIECE) return null;
    if (!HEX64.test(manifestHash)) return null;
    return { kind: 'file', title, size, pieceSize, mimeType, manifestHash };
  }
  return null;
}

export function clampPosition(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(n, PARTY_MAX_POSITION);
}

/** Cria o estado de uma party nova (play automático em 0). */
export function createParty({ partyId, source, byId, byName, now }) {
  return {
    partyId,
    seq: 1,
    source,
    playing: true,
    position: 0,
    serverTs: now,
    byId,
    byName,
    hostId: byId,
    participants: [byId],
  };
}

/** Aplica play/pause/seek. Devolve o novo estado, ou null se o comando não vale. */
export function applyControl(party, msg, { byId, byName, now }) {
  if (!party || msg.partyId !== party.partyId) return null;
  if (typeof msg.playing !== 'boolean') return null;
  return {
    ...party,
    seq: party.seq + 1,
    playing: msg.playing,
    position: clampPosition(msg.position),
    serverTs: now,
    byId,
    byName,
  };
}

export function withParticipant(party, peerId, present) {
  if (!party) return party;
  const has = party.participants.includes(peerId);
  if (present === has) return party;
  const participants = present
    ? [...party.participants, peerId]
    : party.participants.filter((id) => id !== peerId);
  return { ...party, participants };
}

/** Estado enviado aos clientes: participantes que já saíram da sala não contam. */
export function publicParty(party, livePeerIds) {
  if (!party) return null;
  return { ...party, participants: party.participants.filter((id) => livePeerIds.has(id)) };
}

/** Plugins de fonte conhecidos pelo servidor. Só o id circula pela sala; o código fica no app. */
export const PARTY_PLUGIN_IDS = ['archive-org'];

export function addRoomPlugin(current, pluginId) {
  if (typeof pluginId !== 'string' || !PARTY_PLUGIN_IDS.includes(pluginId)) return null;
  const list = Array.isArray(current) ? current : [];
  return list.includes(pluginId) ? list : [...list, pluginId];
}
