/**
 * Estado da watch party de uma sala. O servidor só guarda o último estado e o
 * repete: o vídeo em si nunca passa por aqui (arquivo local vai P2P entre a
 * sala, link direto cada um baixa da própria fonte).
 */

export const PARTY_MAX_TITLE = 120;
export const PARTY_MAX_URL = 2048;
export const PARTY_MAX_POSTER = 120_000;
export const PARTY_MAX_FILE_BYTES = 64 * 1024 * 1024 * 1024;
export const PARTY_MIN_PIECE = 64 * 1024;
export const PARTY_MAX_PIECE = 8 * 1024 * 1024;
export const PARTY_MAX_POSITION = 24 * 60 * 60;
export const PARTY_PLAYBACK_RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
/** Intervalo mínimo entre comandos do mesmo peer (anti-flood). */
export const PARTY_MIN_CONTROL_GAP_MS = 60;
/** Quem só assiste pode pausar/tocar, mas com intervalo: impede flood de play/pause na sala.
 *  Um pouco menor que o do cliente (5 s) para a diferença de relógio não recusar um clique liberado. */
export const PARTY_VIEWER_TOGGLE_GAP_MS = 4500;

const HEX64 = /^[0-9a-f]{64}$/;
const HEX40 = /^[0-9a-f]{40}$/;
const MAX_SUBTITLES = 80;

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
    if (parsed.username || parsed.password) return null;
    return { kind: 'url', title, url: parsed.toString() };
  }
  if (raw.kind === 'youtube') {
    const videoId = typeof raw.videoId === 'string' ? raw.videoId.trim() : '';
    if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) return null;
    return { kind: 'youtube', title, videoId };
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
  if (raw.kind === 'stream') {
    const url = httpUrl(raw.url);
    if (raw.url && !url) return null;
    const infoHash = typeof raw.infoHash === 'string' && raw.infoHash ? raw.infoHash.toLowerCase() : '';
    if (infoHash && !HEX40.test(infoHash)) return null;
    if (!url && !infoHash) return null;
    const fileIdx = raw.fileIdx == null || raw.fileIdx === '' ? 0 : Number(raw.fileIdx);
    if (!Number.isInteger(fileIdx) || fileIdx < 0 || fileIdx > 100_000) return null;
    return { kind: 'stream', title, infoHash, fileIdx, url: url ?? '', subtitles: sanitizeSubtitles(raw.subtitles) };
  }
  return null;
}

const JPEG_DATA = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/;

export function sanitizePartyName(raw) {
  return cleanText(raw, PARTY_MAX_TITLE);
}

export function sanitizePartyAudience(raw) {
  return raw === 'channel' ? 'channel' : 'room';
}

/** URL http(s) ou JPEG pequeno. Qualquer outro conteúdo é descartado. */
export function sanitizePartyOverview(raw) {
  return cleanText(raw, 400);
}

export function sanitizePartyPoster(raw) {
  if (typeof raw !== 'string') return '';
  const value = raw.trim();
  if (!value || value.length > PARTY_MAX_POSTER) return '';
  if (value.startsWith('data:')) return JPEG_DATA.test(value) ? value : '';
  return httpUrl(value) ?? '';
}

function httpUrl(value) {
  if (typeof value !== 'string') return null;
  const url = value.trim();
  if (!url || url.length > PARTY_MAX_URL) return null;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.username || parsed.password) return null;
  return parsed.toString();
}

function sanitizeSubtitles(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const url = httpUrl(item.url);
    if (!url) continue;
    let pathname = '';
    try {
      pathname = new URL(url).pathname.toLowerCase();
    } catch {
      continue;
    }
    // Addons Stremio podem servir SRT ou VTT; alguns CDNs usam URLs sem extensão.
    // Rejeita extensões conhecidas de outros formatos, mas deixa o player validar o conteúdo.
    const extension = pathname.match(/\.([a-z0-9]+)$/)?.[1];
    if (extension && extension !== 'vtt' && extension !== 'srt') continue;
    const lang = cleanText(item.lang, 16) || 'und';
    out.push({ lang, label: cleanText(item.label, 40) || lang, url });
    if (out.length >= MAX_SUBTITLES) break;
  }
  return out;
}

export function clampPlaybackRate(value) {
  const rate = Number(value);
  return PARTY_PLAYBACK_RATES.includes(rate) ? rate : 1;
}

export function clampPosition(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(n, PARTY_MAX_POSITION);
}

/** Cria o estado de uma party nova, parada no começo. Alguém aperta play para sair. */
export function createParty({ partyId, source, byId, byName, now, name = '', poster = '', background = '', logo = '', overview = '', createdByClientId = null, voiceChannel = true, audience = 'room' }) {
  const eventName = typeof name === 'string' ? name : '';
  const eventPoster = typeof poster === 'string' ? poster : '';
  const eventBackground = typeof background === 'string' ? background : '';
  const eventLogo = typeof logo === 'string' ? logo : '';
  const eventOverview = typeof overview === 'string' ? overview : '';
  const eventAudience = audience === 'channel' ? 'channel' : 'room';
  return {
    partyId,
    seq: 1,
    source,
    createdById: byId,
    ...(createdByClientId ? { createdByClientId } : {}),
    ...(eventName ? { name: eventName } : {}),
    ...(eventPoster ? { poster: eventPoster } : {}),
    ...(eventBackground ? { background: eventBackground } : {}),
    ...(eventLogo ? { logo: eventLogo } : {}),
    ...(eventOverview ? { overview: eventOverview } : {}),
    voiceChannel: voiceChannel !== false || eventAudience === 'channel',
    audience: eventAudience,
    playing: false,
    playbackRate: 1,
    position: 0,
    serverTs: now,
    byId,
    byName,
    hostId: byId,
    participants: [byId],
    queue: [],
    queueSeq: 0,
    currentQueueItemId: null,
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
    playbackRate: clampPlaybackRate(msg.playbackRate ?? party.playbackRate ?? 1),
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
  let hostId = !present && party.hostId === peerId
    ? (participants[0] ?? '')
    : party.hostId;
  if (!hostId || !participants.includes(hostId)) {
    hostId = party.createdById && participants.includes(party.createdById)
      ? party.createdById
      : (participants[0] ?? '');
  }
  return { ...party, participants, hostId };
}

/** Quem criou o evento continua podendo mexer na fila mesmo se o host antigo sumiu. */
export function canManagePartyQueue(party, peerId) {
  if (!party || !peerId) return false;
  return party.hostId === peerId || party.createdById === peerId;
}

/** Posição da sala agora, a partir do último comando. */
export function partyPositionAt(party, now) {
  if (!party) return 0;
  const rate = party.playbackRate ?? 1;
  const elapsed = party.playing ? Math.max(0, (now - (party.serverTs || now)) / 1000) * rate : 0;
  return clampPosition((party.position || 0) + elapsed);
}

/**
 * Comando de quem só assiste: só troca play/pausa, nunca posição nem velocidade, e respeita o
 * intervalo. Devolve a mensagem ajustada, ou null quando deve ser ignorada.
 */
export function viewerControl(party, msg, { lastToggleAt = -Infinity, now }) {
  if (!party || typeof msg?.playing !== 'boolean') return null;
  if (msg.playing === party.playing) return null;
  if (now - lastToggleAt < PARTY_VIEWER_TOGGLE_GAP_MS) return null;
  return { ...msg, position: partyPositionAt(party, now), playbackRate: party.playbackRate ?? 1 };
}

/** Quem conduz o vídeo (avança, volta, velocidade): o criador; se ele saiu da sessão, o host. */
export function canSteerParty(party, peer) {
  if (!party || !peer) return false;
  if (peerOwnsParty(party, peer)) return true;
  const creatorHere = party.createdById && party.participants.includes(party.createdById);
  return !creatorHere && party.hostId === peer.id;
}

/** Intervalo mínimo entre convites manuais do mesmo peer (contra spam). */
export const PARTY_INVITE_GAP_MS = 5000;
/** Teto de pessoas por convite. */
export const PARTY_INVITE_MAX_TARGETS = 64;

/**
 * Quem recebe o convite de uma sessão: gente da sala que ainda não está nela, sem quem convida
 * nem o encoder nativo. `channelId` restringe a um canal de voz; `peerIds`, a pessoas escolhidas;
 * sem os dois, a sala toda (o aviso de que a sessão começou).
 */
export function partyInviteTargets(party, peers, { senderId = null, channelId = null, peerIds = null } = {}) {
  if (!party) return [];
  const inside = new Set(party.participants || []);
  const wanted = Array.isArray(peerIds) ? new Set(peerIds.filter((id) => typeof id === 'string')) : null;
  const targets = [];
  for (const peer of peers) {
    if (!peer?.id || peer.id === senderId || peer.encoder || inside.has(peer.id)) continue;
    if (channelId && (peer.voiceChannelId || null) !== channelId) continue;
    if (wanted && !wanted.has(peer.id)) continue;
    targets.push(peer.id);
    if (targets.length >= PARTY_INVITE_MAX_TARGETS) break;
  }
  return targets;
}

/** Quem está na sessão convida; quem a conduz também, mesmo de fora. */
export function canInviteToParty(party, peer) {
  if (!party || !peer) return false;
  return (party.participants || []).includes(peer.id) || canSteerParty(party, peer);
}

/** A sessão começa quando a primeira pessoa entra: é a hora de avisar a sala (uma vez por sessão). */
export function partyJoinAnnounces(partyBefore, joining) {
  if (!partyBefore || !joining) return false;
  if (partyBefore.audience === 'channel') return false;
  return (partyBefore.participants || []).length === 0;
}

/** Quem abriu o evento. O clientId segura isso quando a pessoa sai e volta com outro id. */
export function peerOwnsParty(party, peer) {
  if (!party || !peer) return false;
  if (party.createdById && peer.id === party.createdById) return true;
  if (party.createdByClientId && peer.clientId && peer.clientId === party.createdByClientId) {
    if (!party.hostId || party.hostId === party.createdById) party.hostId = peer.id;
    party.createdById = peer.id;
    return true;
  }
  return false;
}

export function claimPartyCreators(room, peer) {
  if (!room?.parties) return;
  for (const party of room.parties.values()) peerOwnsParty(party, peer);
}

export const MAX_PARTIES_PER_ROOM = 6;

/** Sessões enviadas aos clientes: participantes que já saíram da sala não contam. */
export function publicParties(parties, livePeerIds) {
  if (!parties) return [];
  return [...parties.values()].map((party) => {
    const { createdByClientId, ...rest } = party;
    return {
      ...rest,
      participants: party.participants.filter((id) => livePeerIds.has(id)),
    };
  });
}

export const PARTY_QUEUE_LIMIT = 50;

export function addPartyQueueItem(party, item, position = 'end') {
  const queue = Array.isArray(party?.queue) ? party.queue : [];
  if (!party || queue.length >= PARTY_QUEUE_LIMIT || !item?.id || queue.some((entry) => entry.id === item.id)) return null;
  const nextQueue = position === 'next' ? [item, ...queue] : [...queue, item];
  return { ...party, queue: nextQueue, queueSeq: (party.queueSeq ?? 0) + 1 };
}

export function removePartyQueueItem(party, itemId) {
  const queue = Array.isArray(party?.queue) ? party.queue : [];
  if (!party || !queue.some((item) => item.id === itemId)) return null;
  return { ...party, queue: queue.filter((item) => item.id !== itemId), queueSeq: (party.queueSeq ?? 0) + 1 };
}

export function movePartyQueueItem(party, itemId, toIndex) {
  const queue = Array.isArray(party?.queue) ? [...party.queue] : [];
  if (!party || !Number.isInteger(toIndex) || toIndex < 0 || toIndex >= queue.length) return null;
  const fromIndex = queue.findIndex((item) => item.id === itemId);
  if (fromIndex < 0 || fromIndex === toIndex) return null;
  const [item] = queue.splice(fromIndex, 1);
  queue.splice(toIndex, 0, item);
  return { ...party, queue, queueSeq: (party.queueSeq ?? 0) + 1 };
}

export function clearPartyQueue(party) {
  const queue = Array.isArray(party?.queue) ? party.queue : [];
  if (!party || queue.length === 0) return null;
  return { ...party, queue: [], queueSeq: (party.queueSeq ?? 0) + 1 };
}

/** Avança uma única vez por sequência; vários clientes podem reportar o mesmo fim. */
export function advancePartyQueue(party, msg, { byId, byName, now }) {
  if (!party || !Number.isInteger(msg.expectedSeq) || msg.expectedSeq !== party.seq) return null;
  if (!party.participants.includes(byId)) return null;
  const queue = Array.isArray(party.queue) ? party.queue : [];
  const [next, ...remaining] = queue;
  return {
    ...party,
    seq: party.seq + 1,
    source: next ? next.source : party.source,
    playing: Boolean(next),
    playbackRate: 1,
    position: next ? 0 : clampPosition(msg.position),
    serverTs: now,
    byId,
    byName,
    queue: remaining,
    queueSeq: next ? (party.queueSeq ?? 0) + 1 : (party.queueSeq ?? 0),
    currentQueueItemId: next?.id ?? null,
  };
}

/** Troca o vídeo atual. A fila fica. Quem criou ou é anfitrião pode chamar. */
export function replacePartySource(party, source, { byId, byName, now, overview = '' }) {
  if (!party || !source || !canManagePartyQueue(party, byId) || !party.participants.includes(byId)) return null;
  const nextOverview = typeof overview === 'string' ? overview : '';
  return {
    ...party,
    seq: party.seq + 1,
    source,
    ...(nextOverview ? { overview: nextOverview } : {}),
    playing: false,
    playbackRate: 1,
    position: 0,
    serverTs: now,
    byId,
    byName,
    currentQueueItemId: null,
  };
}

/** Toca imediatamente um item escolhido pelo anfitrião e o remove da fila. */
export function playPartyQueueItem(party, msg, { byId, byName, now }) {
  if (!party || !Number.isInteger(msg.expectedSeq) || msg.expectedSeq !== party.seq) return null;
  if (!canManagePartyQueue(party, byId) || !party.participants.includes(byId)) return null;
  const queue = Array.isArray(party.queue) ? [...party.queue] : [];
  const index = queue.findIndex((item) => item.id === msg.itemId);
  if (index < 0) return null;
  const [item] = queue.splice(index, 1);
  return {
    ...party,
    seq: party.seq + 1,
    source: item.source,
    playing: true,
    playbackRate: 1,
    position: 0,
    serverTs: now,
    byId,
    byName,
    queue,
    queueSeq: (party.queueSeq ?? 0) + 1,
    currentQueueItemId: item.id,
  };
}
