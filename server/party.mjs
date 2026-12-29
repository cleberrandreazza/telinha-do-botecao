/**
 * Estado da watch party de uma sala. O servidor só guarda o último estado e o
 * repete: o vídeo em si nunca passa por aqui (arquivo local vai P2P entre a
 * sala, link direto cada um baixa da própria fonte).
 */

import { heardFromPlayer, queueAutoplays, queueStartFields } from './party-queue-start.mjs';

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
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const VIMEO_VIDEO_ID = /^[0-9]{6,12}$/;
const VIMEO_HASH = /^[A-Za-z0-9]{8,32}$/;
const MAX_SUBTITLES = 80;
const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'www.youtu.be',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
]);

function youtubeUrl(value) {
  if (typeof value !== 'string' || value.length > PARTY_MAX_URL) return null;
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (!YOUTUBE_HOSTS.has(url.hostname.toLowerCase())) return null;
  return url;
}

/** Link no formato de live. VOD em /watch?v= ou youtu.be/ID não entra. */
export function isYouTubeLiveStyleUrl(value) {
  const url = youtubeUrl(value);
  if (!url) return false;
  const segments = url.pathname.split('/').filter(Boolean).map((part) => {
    try {
      return decodeURIComponent(part).toLowerCase();
    } catch {
      return part.toLowerCase();
    }
  });
  if (segments.some((part) => part === 'live' || part === 'live_stream')) return true;
  const liveFlag = (url.searchParams.get('live') ?? '').trim().toLowerCase();
  if (liveFlag && liveFlag !== '0' && liveFlag !== 'false' && liveFlag !== 'no') return true;
  const feature = (url.searchParams.get('feature') ?? '').trim().toLowerCase();
  return feature === 'live' || feature === 'live_stream';
}

function youtubeVideoIdFromUrl(value) {
  const url = youtubeUrl(value);
  if (!url) return '';
  const host = url.hostname.toLowerCase();
  let candidate = '';
  if (host === 'youtu.be' || host === 'www.youtu.be') {
    const parts = url.pathname.split('/').filter(Boolean);
    const head = (parts[0] ?? '').toLowerCase();
    candidate = head === 'live' || head === 'live_stream' ? (parts[1] ?? '') : (parts[0] ?? '');
  } else if (url.pathname === '/watch') {
    candidate = url.searchParams.get('v') ?? '';
  } else {
    const segments = url.pathname.split('/').filter(Boolean);
    if (segments.length >= 2 && ['embed', 'shorts', 'live', 'v'].includes(segments[0].toLowerCase())) {
      candidate = segments[1] ?? '';
    }
  }
  return VIDEO_ID.test(candidate) ? candidate : '';
}

function cleanText(value, max) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max) : '';
}

/** Arquivo que o player já abre. A mesma lista está em web/src/lib/party/playableLink.ts. */
const DIRECT_MEDIA_EXT = /\.(?:mp4|m4v|webm|mov|m3u8)$/i;

/** Link http(s) de MP4, M4V, WebM, MOV ou HLS. Página sem essa extensão não entra. */
export function isDirectPlayableMediaUrl(value) {
  if (typeof value !== 'string' || value.length > PARTY_MAX_URL) return false;
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  if (url.username || url.password) return false;
  return DIRECT_MEDIA_EXT.test(url.pathname.replace(/\/+$/, ''));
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
    if (!isDirectPlayableMediaUrl(parsed.toString())) return null;
    return { kind: 'url', title, url: parsed.toString() };
  }
  if (raw.kind === 'youtube') {
    const videoId = typeof raw.videoId === 'string' ? raw.videoId.trim() : '';
    if (!VIDEO_ID.test(videoId)) return null;
    const proof = typeof raw.url === 'string' ? raw.url : '';
    const live = isYouTubeLiveStyleUrl(proof) && youtubeVideoIdFromUrl(proof) === videoId;
    return live ? { kind: 'youtube', title, videoId, live: true } : { kind: 'youtube', title, videoId };
  }
  if (raw.kind === 'vimeo') {
    const videoId = typeof raw.videoId === 'string' ? raw.videoId.trim() : '';
    if (!VIMEO_VIDEO_ID.test(videoId)) return null;
    const hash = typeof raw.hash === 'string' ? raw.hash.trim() : '';
    if (hash && !VIMEO_HASH.test(hash)) return null;
    return hash ? { kind: 'vimeo', title, videoId, hash } : { kind: 'vimeo', title, videoId };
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
    if (url && !isDirectPlayableMediaUrl(url)) return null;
    const infoHash = typeof raw.infoHash === 'string' && raw.infoHash ? raw.infoHash.toLowerCase() : '';
    if (infoHash && !HEX40.test(infoHash)) return null;
    if (!url && !infoHash) return null;
    const fileIdx = raw.fileIdx == null || raw.fileIdx === '' ? 0 : Number(raw.fileIdx);
    if (!Number.isInteger(fileIdx) || fileIdx < 0 || fileIdx > 100_000) return null;
    const originalLang = typeof raw.originalLang === 'string' ? raw.originalLang.trim().toLowerCase() : '';
    return {
      kind: 'stream',
      title,
      infoHash,
      fileIdx,
      url: url ?? '',
      subtitles: sanitizeSubtitles(raw.subtitles),
      ...(/^[a-z]{2,3}(-[a-z0-9]{2,8})?$/.test(originalLang) ? { originalLang } : {}),
    };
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

/**
 * Arte do item da fila (capa, fundo, logo, sinopse). Só URL http(s): JPEG
 * embutido em até 50 itens deixaria o estado da sala pesado demais.
 */
export function sanitizePartyQueueArt(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const art = {};
  for (const key of ['poster', 'background', 'logo']) {
    const url = typeof raw[key] === 'string' && !raw[key].trim().startsWith('data:') ? httpUrl(raw[key]) : null;
    if (url) art[key] = url;
  }
  const overview = sanitizePartyOverview(raw.overview);
  if (overview) art.overview = overview;
  return Object.keys(art).length ? art : null;
}

const PARTY_ART_KEYS = ['poster', 'background', 'logo', 'overview'];

/** A sessão passa a mostrar a arte do item que entrou. O que o item não tem sai. */
function withQueueItemArt(party, item) {
  const next = { ...party };
  for (const key of PARTY_ART_KEYS) {
    const value = item?.art?.[key];
    if (typeof value === 'string' && value) next[key] = value;
    else delete next[key];
  }
  return next;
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
    const origin = cleanText(item.origin, 40);
    out.push({
      lang,
      label: cleanText(item.label, 40) || lang,
      url,
      ...(origin ? { origin } : {}),
      ...(item.matched === true ? { matched: true } : {}),
    });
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
export function createParty({ partyId, source, byId, byName, now, name = '', poster = '', background = '', logo = '', overview = '', createdByClientId = null, voiceChannel = true, audience = 'room', joinNow = true, admins = undefined, adminPeerIds = undefined, adminClientIds = undefined, viewersCanPlay = false, viewersCanQueue = false }) {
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
    voiceChannel: voiceChannel !== false,
    audience: eventAudience,
    playing: false,
    playbackRate: 1,
    position: 0,
    serverTs: now,
    byId,
    byName,
    hostId: byId,
    // Sem "Iniciar agora" a sessão nasce vazia. Arquivo local sempre inclui quem cria (é a fonte).
    participants: joinNow !== false || source?.kind === 'file' ? [byId] : [],
    // Quem já carregou o vídeo e quem está carregando (dentro do player). Ver setPartyReady.
    readyPeerIds: [],
    readyPendingIds: [],
    // Quem está carregando com o vídeo já iniciado: aparece na lista, mas não segura o play.
    readyLateIds: [],
    // Este vídeo já tocou nesta sessão.
    started: false,
    queue: [],
    queueSeq: 0,
    currentQueueItemId: null,
    viewersCanPlay: viewersCanPlay === true,
    viewersCanQueue: viewersCanQueue === true,
    ...adminFields(sanitizePartyAdmins(admins, { hostId: byId, allowedIds: adminPeerIds, clientIds: adminClientIds })),
  };
}

function adminFields(admins) {
  return admins.length ? { admins } : {};
}

/** Aplica play/pause/seek. Devolve o novo estado, ou null se o comando não vale. */
export function applyControl(party, msg, { byId, byName, now }) {
  if (!party || msg.partyId !== party.partyId) return null;
  if (typeof msg.playing !== 'boolean') return null;
  return {
    ...party,
    seq: party.seq + 1,
    playing: msg.playing,
    started: party.started === true || msg.playing,
    ...(msg.playing && party.queueStart ? { queueStart: null } : {}),
    ended: false,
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
  return {
    ...party,
    participants,
    hostId,
    ...(present ? {} : {
      ...(Array.isArray(party.readyPeerIds)
        ? { readyPeerIds: party.readyPeerIds.filter((id) => id !== peerId) }
        : {}),
      ...(Array.isArray(party.readyPendingIds)
        ? { readyPendingIds: party.readyPendingIds.filter((id) => id !== peerId) }
        : {}),
      ...(Array.isArray(party.readyLateIds)
        ? { readyLateIds: party.readyLateIds.filter((id) => id !== peerId) }
        : {}),
    }),
  };
}

/**
 * O cliente avisa o estado do vídeo local: `true` carregado, `false` carregando e
 * `null` quando saiu do player (não conta mais para ninguém). Quem nunca avisou
 * (cliente antigo, ou fora do player) não entra na espera. Depois do primeiro play,
 * quem carrega vai para `readyLateIds` e a sala segue sem esperar.
 */
export function setPartyReady(party, peerId, ready) {
  if (!party || !peerId || !Array.isArray(party.participants) || !party.participants.includes(peerId)) return party;
  if (ready !== true && ready !== false && ready !== null) return party;
  party = heardFromPlayer(party, peerId, ready);
  const without = (ids) => (Array.isArray(ids) ? ids.filter((id) => id !== peerId) : []);
  // Com o vídeo já iniciado, quem carrega entra sozinho no ponto da sala: os outros não esperam.
  const list = ready === null ? null : ready ? 'readyPeerIds' : party.started === true ? 'readyLateIds' : 'readyPendingIds';
  const lists = ['readyPeerIds', 'readyPendingIds', 'readyLateIds'];
  const isIn = (key) => Array.isArray(party[key]) && party[key].includes(peerId);
  if (lists.every((key) => isIn(key) === (key === list))) return party;
  const next = { ...party };
  for (const key of lists) next[key] = key === list ? [...without(party[key]), peerId] : without(party[key]);
  return next;
}

/** Live do YouTube não espera carregamento: cada cliente entra na borda ao vivo. */
export function partyWaitsForReadiness(party) {
  return !(party?.source?.kind === 'youtube' && party.source.live === true);
}

/**
 * Ninguém está carregando o vídeo dentro do player. Quem está fora do player
 * (ou cliente antigo, que nunca avisa) fica de fora da espera.
 */
export function partyEveryoneReady(party) {
  if (!party || !partyWaitsForReadiness(party)) return true;
  return !(Array.isArray(party.readyPendingIds) && party.readyPendingIds.length > 0);
}

/** Quem troca o vídeo, pula e toca agora: anfitrião, host da sessão ou administrador. */
export function canManagePartyQueue(party, peerId) {
  if (!party || !peerId) return false;
  if (party.hostId === peerId || party.createdById === peerId) return true;
  return Boolean(partyAdmin(party, peerId));
}

/** Adicionar, tirar e reordenar. Com a flag, qualquer pessoa da sessão. */
export function canEditPartyQueue(party, peerId) {
  if (!party || !peerId) return false;
  if (canManagePartyQueue(party, peerId)) return true;
  return party.viewersCanQueue === true && Array.isArray(party.participants) && party.participants.includes(peerId);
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

/** Play, pause e seek: anfitrião, administrador, viewer se a sessão liberou, ou o host se o criador saiu. */
export function canSteerParty(party, peer) {
  if (!party || !peer) return false;
  if (peerOwnsParty(party, peer)) return true;
  if (peer.id && partyAdmin(party, peer.id)) return true;
  if (party.viewersCanPlay === true && peer.id && party.participants?.includes(peer.id)) return true;
  const creatorHere = party.createdById && party.participants.includes(party.createdById);
  return !creatorHere && party.hostId === peer.id;
}

/**
 * Quem pode tirar o vídeo do pause. Anfitrião e administrador.
 * Sem a flag da sessão, um viewer comum não inicia vídeo normal.
 * Live do YouTube continua aberta para quem já está na sessão.
 * Com "Podem controlar o play/pause", quem está na sessão também inicia.
 */
export function canStartPartyPlayback(party, peer) {
  if (!party || !peer?.id) return false;
  if (peerOwnsParty(party, peer)) return true;
  if (partyAdmin(party, peer.id)) return true;
  if (!Array.isArray(party.participants) || !party.participants.includes(peer.id)) return false;
  if (party.source?.kind === 'youtube' && party.source.live === true) return true;
  return party.viewersCanPlay === true;
}

/**
 * Encerrar é de quem criou; administrador não entra. Se quem criou saiu da sala e não há mais
 * ninguém na sessão, qualquer um da sala encerra: o evento não fica preso na lista.
 */
export function canEndParty(party, peer, livePeerIds) {
  if (!party || !peer?.id) return false;
  if (peerOwnsParty(party, peer)) return true;
  if (livePeerIds.has(party.createdById)) return false;
  return !(party.participants ?? []).some((id) => id !== peer.id && livePeerIds.has(id));
}

export const PARTY_ADMIN_LIMIT = 24;
/** Expulsão da sessão: prazo em minutos. Banimento não entra aqui. */
export const PARTY_KICK_MINUTES = [1, 5, 10, 30, 60];

export function partyAdmin(party, peerId) {
  if (!party || !peerId || !Array.isArray(party.admins)) return null;
  return party.admins.find((admin) => admin?.peerId === peerId) ?? null;
}

/** Anfitrião ou administrador. Encerrar a sessão não entra aqui. */
export function canKickPartyViewer(party, peerId) {
  if (!party || !peerId) return false;
  if (party.createdById === peerId) return true;
  return Boolean(partyAdmin(party, peerId));
}

/** Anfitrião ou administrador podem mudar as flags dos viewers e o começo do próximo da fila. */
export function canEditPartyAccess(party, peer) {
  if (!party || !peer) return false;
  if (peerOwnsParty(party, peer)) return true;
  return Boolean(peer.id && partyAdmin(party, peer.id));
}

export function applyPartyAccess(party, patch) {
  if (!party || !patch || typeof patch !== 'object') return null;
  const viewersCanPlay = typeof patch.viewersCanPlay === 'boolean' ? patch.viewersCanPlay : party.viewersCanPlay === true;
  const viewersCanQueue = typeof patch.viewersCanQueue === 'boolean' ? patch.viewersCanQueue : party.viewersCanQueue === true;
  const queueAutoplay = typeof patch.queueAutoplay === 'boolean' ? patch.queueAutoplay : queueAutoplays(party);
  if (
    viewersCanPlay === (party.viewersCanPlay === true)
    && viewersCanQueue === (party.viewersCanQueue === true)
    && queueAutoplay === queueAutoplays(party)
  ) return party;
  return { ...party, viewersCanPlay, viewersCanQueue, queueAutoplay };
}

/**
 * Administradores da sessão. Estar na lista já dá os poderes do anfitrião, menos encerrar.
 * O anfitrião não entra. Só ids permitidos (quem está na sala, ou um admin que ficou de fora).
 */
export function sanitizePartyAdmins(raw, { hostId = '', allowedIds = null, clientIds = null } = {}) {
  if (!Array.isArray(raw)) return [];
  const allowed = allowedIds instanceof Set ? allowedIds : null;
  const clients = clientIds instanceof Map ? clientIds : null;
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const peerId = typeof item === 'string' ? item : (item && typeof item.peerId === 'string' ? item.peerId : '');
    if (!peerId || peerId === hostId || seen.has(peerId)) continue;
    if (allowed && !allowed.has(peerId)) continue;
    seen.add(peerId);
    const fromItem = item && typeof item === 'object' && typeof item.clientId === 'string' ? item.clientId : '';
    const clientId = clients?.get(peerId) || fromItem;
    out.push(clientId ? { peerId, clientId } : { peerId });
    if (out.length >= PARTY_ADMIN_LIMIT) break;
  }
  return out;
}

/** Troca a lista inteira. Quem não vem no pedido deixa de ser administrador. */
export function assignPartyAdmins(party, raw, allowedIds, clientIds = null) {
  if (!party) return null;
  return {
    ...party,
    admins: sanitizePartyAdmins(raw, { hostId: party.createdById || '', allowedIds, clientIds }),
  };
}

/** `ban` dura a sessão. Minutos só os prazos oferecidos. */
export function readPartyKick(msg) {
  if (!msg || typeof msg !== 'object') return null;
  if (msg.ban === true || Number(msg.minutes) === -1) return { ban: true, minutes: 0 };
  const minutes = Number(msg.minutes);
  if (!PARTY_KICK_MINUTES.includes(minutes)) return null;
  return { ban: false, minutes };
}

/** Guarda a expulsão na própria sessão. `until` null é banimento. */
export function applyPartyKick(party, target, { ban, minutes, now }) {
  if (!party || !target?.id) return party;
  const kicks = (Array.isArray(party.kicks) ? party.kicks : []).filter((kick) => {
    if (kick?.peerId === target.id) return false;
    if (target.clientId && kick?.clientId && kick.clientId === target.clientId) return false;
    return true;
  });
  kicks.push({
    peerId: target.id,
    ...(target.clientId ? { clientId: target.clientId } : {}),
    until: ban ? null : now + minutes * 60_000,
  });
  return { ...party, kicks };
}

/** Tira prazos vencidos. Banimento fica. A mesma referência volta quando nada mudou. */
export function prunePartyKicks(party, now) {
  if (!party || !Array.isArray(party.kicks) || party.kicks.length === 0) return party;
  const kicks = party.kicks.filter((kick) => kick?.until == null || kick.until > now);
  if (kicks.length === party.kicks.length) return party;
  return { ...party, kicks };
}

/** Milissegundos até poder voltar. Infinity = banido até a sessão acabar. 0 = livre. */
export function partyKickWaitMs(party, peer, now) {
  const kicks = Array.isArray(party?.kicks) ? party.kicks : [];
  let wait = 0;
  for (const kick of kicks) {
    const same = (peer?.id && kick?.peerId === peer.id)
      || (peer?.clientId && kick?.clientId && kick.clientId === peer.clientId);
    if (!same) continue;
    if (kick.until == null) return Number.POSITIVE_INFINITY;
    const left = Number(kick.until) - now;
    if (left > wait) wait = left;
  }
  return wait > 0 ? wait : 0;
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

/** O clientId devolve o lugar de administrador quando a pessoa volta com outro id. */
export function claimPartyAdmin(party, peer) {
  if (!party || !peer?.id || !peer.clientId || !Array.isArray(party.admins)) return false;
  const index = party.admins.findIndex((admin) => admin?.clientId && admin.clientId === peer.clientId);
  if (index < 0 || party.admins[index].peerId === peer.id) return false;
  const next = party.admins.map((admin, i) => (i === index ? { ...admin, peerId: peer.id } : admin));
  const seen = new Set();
  party.admins = next.filter((admin) => {
    if (!admin?.peerId || seen.has(admin.peerId)) return false;
    seen.add(admin.peerId);
    return true;
  });
  return true;
}

export function claimPartyCreators(room, peer) {
  if (!room?.parties) return;
  for (const party of room.parties.values()) {
    peerOwnsParty(party, peer);
    claimPartyAdmin(party, peer);
  }
}

export const MAX_PARTIES_PER_ROOM = 6;

/** Sessões enviadas aos clientes: participantes que já saíram da sala não contam. */
export function publicParties(parties, livePeerIds) {
  if (!parties) return [];
  const now = Date.now();
  return [...parties.values()].map((party) => {
    const { createdByClientId, kicks, admins, subtitleTiming: _subtitleTiming, queueStart: _queueStart, ...rest } = party;
    const subtitleTiming = currentSubtitleTiming(party);
    const visible = visibleKicks(kicks, now);
    const publicAdmins = Array.isArray(admins)
      ? admins.filter((admin) => admin?.peerId).map((admin) => ({ peerId: admin.peerId }))
      : [];
    const participants = party.participants.filter((id) => livePeerIds.has(id));
    const live = new Set(participants);
    const waits = partyWaitsForReadiness(party);
    return {
      ...rest,
      ...(publicAdmins.length ? { admins: publicAdmins } : {}),
      ...(visible ? { kicks: visible } : {}),
      ...(subtitleTiming ? { subtitleTiming } : {}),
      participants,
      // Live do YouTube não espera: todos aparecem prontos.
      readyPeerIds: waits && Array.isArray(party.readyPeerIds)
        ? party.readyPeerIds.filter((id) => live.has(id))
        : participants,
      readyPendingIds: waits && Array.isArray(party.readyPendingIds)
        ? party.readyPendingIds.filter((id) => live.has(id))
        : [],
      readyLateIds: waits && Array.isArray(party.readyLateIds)
        ? party.readyLateIds.filter((id) => live.has(id))
        : [],
    };
  });
}

function visibleKicks(kicks, now) {
  if (!Array.isArray(kicks)) return null;
  const visible = [];
  for (const kick of kicks) {
    if (!kick || typeof kick.peerId !== 'string') continue;
    if (kick.until != null && !(Number(kick.until) > now)) continue;
    visible.push({ peerId: kick.peerId, until: kick.until ?? null });
  }
  return visible;
}

/** O pedido fala da fonte que está tocando? Torrent + arquivo, ou o mesmo link. */
function sameStreamSource(source, msg) {
  if (source?.kind !== 'stream' || !msg || typeof msg !== 'object') return false;
  const hash = typeof msg.infoHash === 'string' ? msg.infoHash.toLowerCase() : '';
  if (source.infoHash) {
    const fileIdx = msg.fileIdx == null ? 0 : Number(msg.fileIdx);
    return hash === source.infoHash && fileIdx === source.fileIdx;
  }
  return !hash && Boolean(source.url) && httpUrl(msg.url) === source.url;
}

/**
 * Legendas achadas depois que o vídeo abriu (hash do arquivo). Entram na fonte
 * atual sem mudar o seq: ninguém reinicia o vídeo. `null` quando nada muda.
 */
export function addPartySourceSubtitles(party, msg, peerId) {
  if (!party || !canEditPartyQueue(party, peerId) || !party.participants.includes(peerId)) return null;
  if (!sameStreamSource(party.source, msg)) return null;
  const current = Array.isArray(party.source.subtitles) ? party.source.subtitles : [];
  const merged = [...current];
  let changed = false;
  for (const item of sanitizeSubtitles(msg.subtitles)) {
    const at = merged.findIndex((entry) => entry.url === item.url);
    if (at !== -1) {
      // Já na lista: só sobe para "combina com o arquivo" quando veio pelo hash.
      if (item.matched && !merged[at].matched) {
        merged[at] = { ...merged[at], matched: true };
        changed = true;
      }
      continue;
    }
    if (merged.length >= MAX_SUBTITLES) continue;
    merged.push(item);
    changed = true;
  }
  if (!changed) return null;
  return { ...party, source: { ...party.source, subtitles: merged } };
}

/**
 * Atraso e velocidade que alguém já acertou para uma legenda baixada. Vale para quem está na
 * sessão, não só para quem conduz: é medida, não escolha. O primeiro fica, para a sala inteira
 * ver a mesma fala. Fica fora de `source` (app antigo reabriria o vídeo) e guarda de que vídeo é:
 * trocou, deixa de valer. Não muda o seq. `null` quando nada muda.
 */
export function setPartySubtitleTiming(party, msg, peerId) {
  if (!party || !party.participants?.includes(peerId) || !sameStreamSource(party.source, msg)) return null;
  if (currentSubtitleTiming(party)) return null;
  const url = httpUrl(msg.subtitleUrl);
  if (!url || !party.source.subtitles?.some((item) => item.url === url)) return null;
  const { offset, scale } = msg;
  if (typeof offset !== 'number' || !Number.isFinite(offset) || Math.abs(offset) > 180) return null;
  if (typeof scale !== 'number' || !(scale >= 0.9 && scale <= 1.1)) return null;
  return { ...party, subtitleTiming: { url, offset, scale, media: streamMedia(party.source) } };
}

const streamMedia = (source) => (source?.kind === 'stream' ? `${source.infoHash || source.url}#${source.fileIdx}` : '');

/** O ajuste guardado, se ainda for do vídeo atual. */
function currentSubtitleTiming(party) {
  const { media, ...timing } = party.subtitleTiming ?? {};
  return media && media === streamMedia(party.source) ? timing : null;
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

/** Itens que saíram da fila entre dois estados, com a posição que ocupavam (para o "Desfazer"). */
export function removedPartyQueueItems(before, after) {
  const kept = new Set((after?.queue ?? []).map((item) => item.id));
  return (before?.queue ?? [])
    .map((item, index) => ({ item, index }))
    .filter((entry) => !kept.has(entry.item.id));
}

/** Devolve itens à fila na posição de antes, com o autor original. Null: nada coube ou já voltou. */
export function restorePartyQueueItems(party, removed) {
  if (!party || !Array.isArray(removed)) return null;
  const queue = Array.isArray(party.queue) ? [...party.queue] : [];
  const before = queue.length;
  for (const { item, index } of removed) {
    if (queue.length >= PARTY_QUEUE_LIMIT) break;
    if (queue.some((entry) => entry.id === item.id)) continue;
    queue.splice(Math.min(index, queue.length), 0, item);
  }
  if (queue.length === before) return null;
  return { ...party, queue, queueSeq: (party.queueSeq ?? 0) + 1 };
}

/** Fontes com começo e fim fixos. YouTube e Vimeo contam o próprio tempo (e têm live). */
const PARTY_FILE_KINDS = new Set(['stream', 'url', 'file']);
/** Quanto (s) o fim relatado pode passar da posição da sala. */
const PARTY_END_AHEAD_S = 90;

/**
 * O vídeo chegou ao fim. A sala para nesse ponto e a fila fica.
 * Quem está na sessão escolhe tocar de novo ou passar para o próximo.
 * Vários clientes podem reportar o mesmo fim; só o primeiro vale.
 *
 * Num arquivo, um fim muito à frente do relógio da sala é leitura que falhou em um dos players
 * (torrent parado): ele manda a duração do filme como posição. Não encerra para todo mundo.
 */
export function finishPartyPlayback(party, msg, { byId, byName, now }) {
  if (!party || !Number.isInteger(msg.expectedSeq) || msg.expectedSeq !== party.seq) return null;
  if (!party.participants.includes(byId)) return null;
  // Já terminou: um player parado no fim avisa de novo a cada sequência nova.
  if (party.ended) return null;
  if (
    PARTY_FILE_KINDS.has(party.source?.kind)
    && clampPosition(msg.position) - partyPositionAt(party, now) > PARTY_END_AHEAD_S
  ) return null;
  return {
    ...party,
    seq: party.seq + 1,
    playing: false,
    ended: true,
    position: clampPosition(msg.position),
    serverTs: now,
    byId,
    byName,
  };
}

/**
 * Quem pode mandar `party-queue-next`: anfitrião/administrador a qualquer hora; quem só assiste
 * apenas no avanço automático, depois que a sala confirmou o fim e ainda há próximo na fila.
 */
export function canAdvancePartyQueue(party, peerId, expectedSeq) {
  if (!party || !party.participants?.includes(peerId)) return false;
  if (canManagePartyQueue(party, peerId)) return true;
  return party.ended === true
    && expectedSeq === party.seq
    && Array.isArray(party.queue)
    && party.queue.length > 0;
}

/** Avança uma única vez por sequência; vários clientes podem reportar o mesmo fim. */
export function advancePartyQueue(party, msg, { byId, byName, now }) {
  if (!party || !Number.isInteger(msg.expectedSeq) || msg.expectedSeq !== party.seq) return null;
  if (!party.participants.includes(byId)) return null;
  const queue = Array.isArray(party.queue) ? party.queue : [];
  const [next, ...remaining] = queue;
  return {
    ...(next ? withQueueItemArt(party, next) : party),
    seq: party.seq + 1,
    source: next ? next.source : party.source,
    ended: false,
    playbackRate: 1,
    position: next ? 0 : clampPosition(msg.position),
    serverTs: now,
    byId,
    byName,
    queue: remaining,
    queueSeq: next ? (party.queueSeq ?? 0) + 1 : (party.queueSeq ?? 0),
    currentQueueItemId: next?.id ?? null,
    readyPeerIds: [],
    readyPendingIds: [],
    readyLateIds: [],
    ...(next
      ? queueStartFields(party, next.source, { now, autoplay: queueAutoplays(party), waits: partyWaitsForReadiness(next) })
      : { playing: false, started: false, queueStart: null }),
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
    ended: false,
    playbackRate: 1,
    position: 0,
    serverTs: now,
    byId,
    byName,
    currentQueueItemId: null,
    readyPeerIds: [],
    readyPendingIds: [],
    readyLateIds: [],
    started: false,
    queueStart: null,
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
    ...withQueueItemArt(party, item),
    seq: party.seq + 1,
    source: item.source,
    ended: false,
    playbackRate: 1,
    position: 0,
    serverTs: now,
    byId,
    byName,
    queue,
    queueSeq: (party.queueSeq ?? 0) + 1,
    currentQueueItemId: item.id,
    readyPeerIds: [],
    readyPendingIds: [],
    readyLateIds: [],
    // "Tocar agora" é um play: toca mesmo com o começo automático desligado.
    ...queueStartFields(party, item.source, { now, autoplay: true, waits: partyWaitsForReadiness(item) }),
  };
}
