import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import { randomBytes } from 'node:crypto';

// No Render as variáveis já vêm do painel. Aqui o .env local só preenche o que falta.
const envFile = join(dirname(fileURLToPath(import.meta.url)), '.env');
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}
import {
  announcedPeer,
  publicPeer,
  relayLinkRole,
  relayOfferAllowed,
  relayTreeAllowed,
  relayPurpose,
  relaySharerId,
  telemetryTargets,
  webViewerLimit,
  readWebTreeSlots,
  summarizePlan,
  summarizeTelemetry,
} from './relay-protocol.mjs';
import { callWebQueue, claimWebSeat, leaveWebQueue } from './web-queue.mjs';
import { createConnectionLog } from './connection-log.mjs';
import {
  canWatchStream,
  channelHistory,
  chatRecipientIds,
  claimVoiceHold,
  aloneInVoiceChannel,
  createVoiceChannel,
  deleteChannelIfEmpty,
  emptyVoiceChannelNamed,
  ensurePartyChannel,
  findChannelByKind,
  partyAudienceChannel,
  peerVoiceRoom,
  releasePartyChannel,
  retitlePartyChannel,
  liveChatChannelId,
  rememberWatch,
  resolveChatChannel,
  ROOM_CHAT_CHANNEL,
  forgetWatch,
  expireVoiceHolds,
  holdVoiceSeat,
  listChannels,
  watchedSharerIds,
  adoptChannelOwnership,
  movePeerToChannel,
  peerOwnsChannel,
  peerOwnsRoom,
  renameVoiceChannel,
  sanitizeChannelName,
} from './voice-channels.mjs';
import {
  appendRoomNotice,
  applyProfileUpdate,
  assignProfile,
  createPresenceTracker,
  presenceKey,
  readClientId,
  clientIdFor,
  roomNoticePayload,
} from './room-presence.mjs';
import { addBan, banRemainingMs, formatBanWait, partyBans, sanitizeKickMinutes } from './moderation.mjs';
import { encoderFor, readEncoder, relaySpeaker, signalDestination, staleSelves, visibleHost } from './native-host.mjs';
import { createDiscordStore } from './discord-store.mjs';
import { createDiscordOAuth } from './discord-oauth.mjs';
import { createDiscordGateway, createVoiceStateTracker } from './discord-gateway.mjs';
import { ensureVoiceRoom, restoreVoiceRoom, normalizeWebOrigin, cancelRoomHold, holdEmptyRoom } from './discord-rooms.mjs';
import { createTurnCredentialsHandler } from './turn-credentials.mjs';
import { createProblemReportHandler } from './problem-report.mjs';
import { clientNeedsUpdate } from './client-version.mjs';
import { handleLinkPreviewRequest } from './link-preview.mjs';
import { handleYouTubeStoryboardRequest } from './youtube-storyboard.mjs';
import { handleVimeoStoryboardRequest } from './vimeo-storyboard.mjs';
import { readChatFileAttachment, readChatImageDataUrl } from './chat-attachments.mjs';
import {
  PARTY_MIN_CONTROL_GAP_MS,
  addPartyQueueItem,
  addPartySourceSubtitles,
  advancePartyQueue,
  canAdvancePartyQueue,
  finishPartyPlayback,
  applyControl,
  applyPartyKick,
  assignPartyAdmins,
  canSteerParty,
  canStartPartyPlayback,
  canKickPartyViewer,
  partyEveryoneReady,
  setPartySubtitleTiming,
  partyKickWaitMs,
  partyPositionAt,
  prunePartyKicks,
  readPartyKick,
  clearPartyQueue,
  canManagePartyQueue,
  canEditPartyQueue,
  canEndParty,
  canEditPartyAccess,
  applyPartyAccess,
  partyAdmin,
  claimPartyCreators,
  createParty,
  MAX_PARTIES_PER_ROOM,
  peerOwnsParty,
  movePartyQueueItem,
  playPartyQueueItem,
  publicParties,
  removePartyQueueItem,
  removedPartyQueueItems,
  restorePartyQueueItems,
  replacePartySource,
  sanitizePartyAudience,
  sanitizePartyName,
  sanitizePartyOverview,
  sanitizePartyPoster,
  sanitizePartyQueueArt,
  sanitizePartySource,
  setPartyReady,
  withParticipant,
} from './party.mjs';
import { QUEUE_START_CHECK_MS, queueStartDue, startQueued } from './party-queue-start.mjs';

// ── Config ──────────────────────────────────────────────
const PORT = parseInt(process.env.PORT || '4000', 10);
/** Piso do app desktop. `MIN_CLIENT_VERSION` ganha; sem ela vale a versão deste package.json. */
const MIN_CLIENT_VERSION = readMinClientVersion();

function readMinClientVersion() {
  const fromEnv = (process.env.MIN_CLIENT_VERSION || '').trim();
  if (fromEnv) return fromEnv.replace(/^v/i, '');
  try {
    const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
    if (typeof pkg.version === 'string' && pkg.version.trim()) return pkg.version.trim().replace(/^v/i, '');
  } catch { /* sem package.json ao lado do processo */ }
  return '0.0.0';
}

// Diário de tentativas de assistir (uma linha por tentativa). Só o servidor; nenhuma mensagem muda.
const connectionLog = createConnectionLog();
function connectionSide(peer) {
  return { id: peer.id, kind: peer.isDesktop ? 'app' : 'site', version: peer.clientVersion ?? null };
}
// Guarda a versão do cliente para o diário; só número de versão válido passa.
function noteClientVersion(peer, msg) {
  const version = typeof msg?.clientVersion === 'string' ? msg.clientVersion.trim() : '';
  peer.clientVersion = /^v?\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(version) ? version : null;
}

function rejectIfUpdateRequired(ws, msg) {
  if (!clientNeedsUpdate(msg?.clientVersion, MIN_CLIENT_VERSION, msg?.isDesktop === true)) return false;
  send(ws, {
    type: 'error',
    code: 'UPDATE_REQUIRED',
    message: 'Atualize o aplicativo para continuar.',
  });
  return true;
}
const MAX_ROOMS = 256;
const MAX_CONNECTIONS = 512;
const HEARTBEAT_INTERVAL = 10_000;
// Sem mensagem nem pong por este tempo = desconecta. O app desiste do socket mudo em 15 s e
// volta com outro; um prazo longo aqui deixa a pessoa duplicada na sala.
const PEER_TTL = 35_000;

// Sala vazia não some na hora: ela espera este tempo antes de ser removida.
// É o que permite a reconexão depois do F5 — quem recarregou a página volta
// para o MESMO código (e com o histórico do chat intacto).
// O env existe só para o teste de fumaça encurtar a janela.
const ROOM_EMPTY_GRACE_MS = parseInt(process.env.ROOM_EMPTY_GRACE_MS || '30000', 10);
/** Evento de watch party sobrevive 5 min depois que o último sai da sala. */
const PARTY_ROOM_HOLD_MS = 5 * 60 * 1000;
const DISCORD_VOICE_GRACE_MS = 10_000;
/** O código do canal fica no banco: a sala apagada volta igual quando alguém entra. */
const DISCORD_ROOM_HOLD_MS = 5 * 60 * 1000;
/** De quanto em quanto tempo a fila de navegadores confere se abriu vaga. */
const WEB_QUEUE_INTERVAL_MS = 1_000;
/** Navegadores atendidos direto por quem transmite. A árvore soma as vagas dela; o app não conta. */
const MAX_WEB_VIEWERS_PER_STREAM = parseInt(process.env.MAX_WEB_VIEWERS_PER_STREAM || '2', 10);

// ── Chat ────────────────────────────────────────────────
const CHAT_MAX_LENGTH = 500;        // caracteres por mensagem
const CHAT_HISTORY_LIMIT = 50;      // mensagens guardadas por sala
const CHAT_RATE_LIMIT_MS = 500;     // intervalo mínimo entre mensagens do mesmo peer
const CHAT_CLIENT_ID_MAX_LENGTH = 64; // tamanho máximo do clientId vindo do cliente
const PRESENCE_NOTICE_GRACE_MS = parseInt(process.env.PRESENCE_NOTICE_GRACE_MS || '0', 10);
/** JPEG em data URL: evita payloads enormes no WebSocket. */
const STREAM_PREVIEW_MAX_BYTES = 256 * 1024;
/** GIFs de 4 MB usam cerca de 5.6 MB em Base64; reserve espaço para JSON e metadata. */
const CHAT_WS_MAX_PAYLOAD = 8 * 1024 * 1024;

function previewSpeaker(peer, room) {
  if (peer.encoder && peer.encoderHostId) {
    const host = room?.peers.get(peer.encoderHostId);
    if (host) return host.id;
  }
  return peer.id;
}

function clearStreamPreview(room, peerId) {
  if (!room?.streamPreviews) return;
  room.streamPreviews.delete(peerId);
}

function broadcastStreamPreview(room, fromPeerId, payload) {
  const sharer = room.peers.get(fromPeerId);
  const message = { type: 'stream-preview', from: fromPeerId, ...payload };
  for (const viewer of room.peers.values()) {
    if (viewer.encoder) continue;
    if (viewer.id !== fromPeerId && sharer && !canWatchStream(sharer, viewer)) continue;
    send(viewer.ws, message);
  }
}

let nextChatId = 1;
const presence = createPresenceTracker({ graceMs: PRESENCE_NOTICE_GRACE_MS });

// ── State ───────────────────────────────────────────────
/** @type {Map<string, Room>} code → Room */
const rooms = new Map();
const roomInvites = new Map();

let discordStore = null;
let discordOAuth = null;
const discordVoiceTracker = createVoiceStateTracker({ onChange: (userId, state) => onDiscordVoiceChange(userId, state) });

/** @type {Map<WebSocket, PeerInfo>} */
const peers = new Map();

let nextPeerId = 1;

/**
 * @typedef {{ id: string, ws: WebSocket, nickname: string, avatarUrl: string, clientId: string, presenceKey: string, roomCode: string|null, isSharing: boolean, isDesktop: boolean, clientType: 'web'|'desktop', encoder: boolean, encoderHostId: string|null, transmissionId: string|null, lastSeen: number, lastChatAt: number, discordUserId: string|null, discordGuildId: string|null, discordVoiceChannelId: string|null, discordFollow: boolean, discordGraceTimer: NodeJS.Timeout|null, micMuted: boolean, deafened: boolean, camOn: boolean, speaking: boolean }} PeerInfo
 * @typedef {{ id: string, from: string, nickname: string, text: string, ts: number, clientId: string|null }} ChatEntry
 * @typedef {{ code: string, password: string|null, peers: Map<string, PeerInfo>, createdAt: number, history: ChatEntry[], emptySince: number|null, cleanupTimer: NodeJS.Timeout|null, voiceChannelId: string|null, discordPrivate: boolean, discordRestricted: boolean, discordHoldTimer: NodeJS.Timeout|null, streamPreviews: Map<string, { dataUrl: string, width: number, height: number, fps: number|null }> }} Room
 */

// ── Helpers ─────────────────────────────────────────────
function generateCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sem I/1/O/0
  let code;
  do {
    code = Array.from(randomBytes(6), b => chars[b % chars.length]).join('');
  } while (rooms.has(code));
  return code;
}

/**
 * Sanitiza texto de chat: remove caracteres de controle (menos `\n`),
 * apara espaços e corta no limite. Texto vazio vira string vazia.
 */
function sanitizeChatText(input) {
  if (typeof input !== 'string') return '';
  return input
    .replace(/[\x00-\x09\x0B-\x1F\x7F]/g, '')
    .trim()
    .slice(0, CHAT_MAX_LENGTH);
}

function readClientType(msg) {
  if (msg?.clientType === 'desktop' || msg?.clientType === 'web') return msg.clientType;
  return msg?.isDesktop === true ? 'desktop' : 'web';
}

/** Conta só sockets abertos. Não inclui sala, apelido nem identificador. */
function presenceSnapshot() {
  let web = 0;
  let desktop = 0;
  for (const peer of peers.values()) {
    if (peer.ws.readyState !== WebSocket.OPEN) continue;
    if (peer.clientType === 'desktop') desktop += 1;
    else web += 1;
  }
  return { total: web + desktop, web, desktop };
}

function activeRoomCount() {
  let count = 0;
  for (const room of rooms.values()) {
    if (room.peers.size > 0) count += 1;
  }
  return count;
}

let presenceTimer = null;

function broadcastPresenceStats() {
  clearTimeout(presenceTimer);
  presenceTimer = setTimeout(() => {
    presenceTimer = null;
    const stats = { type: 'presence-stats', ...presenceSnapshot() };
    for (const peer of peers.values()) {
      if (peer.ws.readyState === WebSocket.OPEN) send(peer.ws, stats);
    }
  }, 500);
}

function sendPresenceNow(ws) {
  if (ws.readyState !== WebSocket.OPEN) return;
  send(ws, { type: 'presence-stats', ...presenceSnapshot() });
}

function applyClientType(ws, peer, msg) {
  const next = readClientType(msg);
  peer.isDesktop = next === 'desktop';
  if (peer.clientType === next && ws.clientType === next) return;
  peer.clientType = next;
  ws.clientType = next;
  sendPresenceNow(ws);
  broadcastPresenceStats();
}

function send(ws, msg) {
  if (ws.readyState === 1) {
    ws.send(JSON.stringify(msg));
  }
}

function broadcast(room, msg, excludeId = null) {
  for (const peer of room.peers.values()) {
    if (peer.id !== excludeId) {
      send(peer.ws, msg);
    }
  }
}

/** Sem nome próprio, o canal da sessão leva o título do item que entrou da fila. */
function retitlePartyAfterQueue(room, party) {
  if (party.name) return;
  if (retitlePartyChannel(room, party.partyId, party.source?.title)) broadcastVoice(room);
}

function broadcastVoice(room) {
  broadcast(room, { type: 'voice-channels', channels: listChannels(room) });
}

/** A reserva do F5 expira e, se ninguém voltou, o canal some. */
function scheduleVoiceHoldExpiry(room) {
  if (room.voiceHoldTimer) clearTimeout(room.voiceHoldTimer);
  room.voiceHoldTimer = null;
  if (!room.voiceHolds?.size) return;
  let soonest = Infinity;
  for (const hold of room.voiceHolds.values()) soonest = Math.min(soonest, hold.until);
  const delay = Math.max(0, soonest - Date.now());
  room.voiceHoldTimer = setTimeout(() => {
    room.voiceHoldTimer = null;
    const removed = expireVoiceHolds(room);
    if (removed.length > 0 && room.peers.size > 0) broadcastVoice(room);
    if (room.voiceHolds?.size) scheduleVoiceHoldExpiry(room);
  }, delay);
  if (typeof room.voiceHoldTimer.unref === 'function') room.voiceHoldTimer.unref();
}

function sendChannelHistory(room, peer, channelId = undefined) {
  if (!peer?.ws || peer.encoder) return;
  const scope = channelId === undefined ? (peer.voiceChannelId || null) : channelId;
  const history = Array.isArray(room.history) ? room.history : [];
  send(peer.ws, { type: 'chat-history', channelId: scope, messages: channelHistory(history, scope).map((entry) => (
    entry.clientId ? { ...entry, clientId: clientIdFor(entry, peer) } : entry
  )) });
}

function syncVoiceMove(room, peer) {
  broadcastVoice(room);
  broadcast(room, { type: 'peer-updated', peer: publicPeer(peer) });
  sendChannelHistory(room, peer);
  releaseBlockedViewers(room);
}

/** Quem estava assistindo uma live restrita ao canal sai dela ao mudar de canal. O preview continua na sala. */
function releaseBlockedViewers(room) {
  for (const watcher of room.peers.values()) {
    if (watcher.encoder) continue;
    for (const sharerId of watchedSharerIds(watcher)) {
      const sharer = room.peers.get(sharerId);
      if (!sharer || canWatchStream(sharer, watcher)) continue;
      forgetWatch(watcher, sharerId);
      broadcast(room, { type: 'peer-updated', peer: publicPeer(watcher) });
      const dest = encoderFor(room.peers, sharer.id) || sharer;
      send(dest.ws, { type: 'stop-watching', from: watcher.id });
      send(watcher.ws, {
        type: 'stream-channel-blocked',
        sharerId: sharer.id,
        message: 'Essa transmissão é só para quem está no mesmo canal de voz.',
      });
    }
  }
}

let nextPartyId = 1;
let nextPartyQueueItemId = 1;

function roomMemberIds(room, exceptId = '') {
  const ids = new Set();
  for (const other of room.peers.values()) {
    if (!other.encoder && other.id !== exceptId) ids.add(other.id);
  }
  return ids;
}

function roomClientIds(room) {
  const ids = new Map();
  for (const other of room.peers.values()) {
    if (!other.encoder && other.clientId) ids.set(other.id, other.clientId);
  }
  return ids;
}

/** Prazo da expulsão gravada na sessão, ou do mapa antigo. Infinity = banido até a sessão acabar. */
function partyReturnWait(room, party, peer, now) {
  const pruned = prunePartyKicks(party, now);
  if (pruned !== party) room.parties.set(party.partyId, pruned);
  const stored = partyKickWaitMs(pruned, peer, now);
  const legacy = banRemainingMs(room.partyBans?.get(party.partyId), peer, now);
  return Math.max(stored, legacy);
}

function denyPartyReturn(ws, wait) {
  if (!(wait > 0)) return false;
  const message = Number.isFinite(wait)
    ? `Você foi removido desta sessão. Pode voltar em ${formatBanWait(wait)}.`
    : 'Você foi banido desta sessão e não pode voltar enquanto ela existir.';
  send(ws, { type: 'error', code: 'party-banned', message });
  return true;
}

/** Envia as sessões de watch party da sala a todos, ou só a `only`. */
function sendPartyState(room, only = null) {
  const live = new Set(room.peers.keys());
  const payload = {
    type: 'parties-state',
    parties: publicParties(room.parties, live),
    serverNow: Date.now(),
  };
  if (only) send(only.ws, payload);
  else broadcast(room, payload);
}

/** O vídeo da fila toca quando carregou para quem está no player. Confere até tocar ou a espera acabar. */
function watchQueueStart(room, partyId) {
  const started = room.parties.get(partyId)?.queueStart?.at;
  if (started === undefined) return;
  const timer = setInterval(() => {
    const party = rooms.get(room.code) === room ? room.parties?.get(partyId) : null;
    // Encerrada, tocou, ou a fila andou de novo (essa troca tem a própria espera).
    if (party?.queueStart?.at !== started) {
      clearInterval(timer);
      return;
    }
    const now = Date.now();
    if (!queueStartDue(party, now)) return;
    clearInterval(timer);
    room.parties.set(partyId, startQueued(party, now));
    console.log(`[party] ${room.code}/${partyId}: próximo da fila tocando após ${now - started} ms`);
    sendPartyState(room);
  }, QUEUE_START_CHECK_MS);
  timer.unref?.();
}

const PARTY_EMPTY_END_MS = 5 * 60 * 1000;
/** Folga sobre os 8 s em que o app mostra o "Desfazer". */
const PARTY_QUEUE_UNDO_MS = 15_000;
function clearPartyEmptyTimer(room, partyId) {
  const timers = room.partyEmptyTimers;
  const timer = timers?.get(partyId);
  if (timer) clearTimeout(timer);
  timers?.delete(partyId);
}

function schedulePartyEmptyEnd(room, partyId) {
  clearPartyEmptyTimer(room, partyId);
  room.partyEmptyTimers ??= new Map();
  const timer = setTimeout(() => {
    room.partyEmptyTimers.delete(partyId);
    const party = room.parties?.get(partyId);
    if (!party || party.participants.length > 0) return;
    room.parties.delete(partyId);
    room.partyBans?.delete(partyId);
    const released = releasePartyChannel(room, partyId);
    sendPartyState(room);
    if (released) broadcastVoice(room);
  }, PARTY_EMPTY_END_MS);
  timer.unref?.();
  room.partyEmptyTimers.set(partyId, timer);
}

function roomPrivateFlag(room) {
  return Boolean(room.password || room.discordPrivate || room.discordRestricted);
}

/** Sala do Discord sem ninguém: some sozinha se ninguém entrar. */
function holdEmptyDiscordRoom(room) {
  holdEmptyRoom(rooms, room, DISCORD_ROOM_HOLD_MS, () => console.log(`[discord] sala da call liberada: ${room.code}`));
}

/**
 * Sala que ficou vazia não é removida na hora. Sem evento, espera
 * ROOM_EMPTY_GRACE_MS para o F5. Com watch party, espera 5 min.
 */
function scheduleRoomCleanup(room) {
  cancelRoomHold(room);
  if (room.cleanupTimer) return;
  room.emptySince = Date.now();
  const wait = room.parties?.size ? PARTY_ROOM_HOLD_MS : ROOM_EMPTY_GRACE_MS;
  room.cleanupTimer = setTimeout(() => {
    room.cleanupTimer = null;
    // alguém pode ter voltado dentro da janela: nesse caso, não remove
    if (room.peers.size > 0) {
      room.emptySince = null;
      return;
    }
    room.history = [];
    if (room.voiceHoldTimer) clearTimeout(room.voiceHoldTimer);
    room.voiceHoldTimer = null;
    presence.clearRoom(room.code);
    rooms.delete(room.code);
    console.log(`[sala] removida: ${room.code}`);
  }, wait);
  // a limpeza não pode segurar o processo do Node vivo
  if (typeof room.cleanupTimer.unref === 'function') room.cleanupTimer.unref();
}

/** A sala voltou a ter gente: cancela a remoção pendente. */
function cancelRoomCleanup(room) {
  cancelRoomHold(room);
  if (!room.cleanupTimer) return;
  clearTimeout(room.cleanupTimer);
  room.cleanupTimer = null;
  room.emptySince = null;
}

function broadcastNotice(room, entry, exceptId = null) {
  for (const other of room.peers.values()) {
    if (other.id !== exceptId) send(other.ws, roomNoticePayload(entry, other));
  }
}

function commitNotice(room, peer, notice) {
  return appendRoomNotice(room.history, {
    id: `m${nextChatId++}`,
    from: peer.id,
    nickname: peer.nickname,
    notice,
    ts: Date.now(),
    clientId: peer.clientId || null,
  });
}

function assignIdentity(peer, msg, discordProfile) {
  peer.clientId = readClientId(msg.clientId);
  peer.presenceKey = presenceKey({ clientId: peer.clientId, peerId: peer.id });
  assignProfile(peer, msg, discordProfile);
}

const DISCORD_IDENTITY_TIMEOUT_MS = 3000;

/** Conta do Discord da mensagem. Banco lento ou fora do ar vira `null`: não segura a entrada na sala. */
async function discordIdentity(msg) {
  const token = typeof msg.discordSession === 'string' ? msg.discordSession : '';
  if (!discordOAuth || !/^[A-Za-z0-9_-]{40,64}$/.test(token)) return null;
  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(null), DISCORD_IDENTITY_TIMEOUT_MS); });
  const identity = discordOAuth.validateIdentity(token).catch(() => null);
  return Promise.race([identity, timeout]).finally(() => clearTimeout(timer));
}

/** Entrada nova vira linha no chat. A saída também, na hora. */
function announceArrival(room, peer) {
  if (!Array.isArray(room.history)) room.history = [];
  if (presence.noteJoin(room.code, peer.presenceKey) === 'reconnect') return null;
  return commitNotice(room, peer, 'join');
}

function clearWatchingSharerForViewers(room, sharerId) {
  for (const watcher of room.peers.values()) {
    if (watcher.encoder || !watchedSharerIds(watcher).has(sharerId)) continue;
    forgetWatch(watcher, sharerId);
    broadcast(room, { type: 'peer-updated', peer: publicPeer(watcher) });
  }
}

/** A árvore e a fila eram da live que acabou: a próxima começa sem elas. */
function forgetRelayTree(sharer) {
  sharer.relayParents = null;
  sharer.webTreeSlots = 0;
  sharer.webQueue = [];
}

/** Navegadores que assistem a esta live e quantos cabem agora. */
function webSeats(room, sharer) {
  let taken = 0;
  let desktops = 0;
  for (const viewer of room.peers.values()) {
    if (viewer.encoder || !watchedSharerIds(viewer).has(sharer.id)) continue;
    if (viewer.isDesktop) desktops += 1;
    else taken += 1;
  }
  return { taken, limit: webViewerLimit(sharer, MAX_WEB_VIEWERS_PER_STREAM, desktops), now: Date.now() };
}

/** Avisa quem está na fila quando abre uma vaga, na ordem de chegada. */
function callWaitingWebViewers() {
  for (const room of rooms.values()) {
    for (const sharer of room.peers.values()) {
      if (!sharer.webQueue?.length) continue;
      const canWatch = (id) => {
        const viewer = room.peers.get(id);
        return !!viewer && sharer.isSharing && canWatchStream(sharer, viewer);
      };
      for (const id of callWebQueue(sharer, { ...webSeats(room, sharer), canWatch })) {
        send(room.peers.get(id).ws, { type: 'stream-web-ready', sharerId: sharer.id });
      }
    }
  }
}
setInterval(callWaitingWebViewers, WEB_QUEUE_INTERVAL_MS).unref();

function removeFromRoom(peer, { kicked = false } = {}) {
  if (peer.discordGraceTimer) {
    clearTimeout(peer.discordGraceTimer);
    peer.discordGraceTimer = null;
  }
  if (!peer.roomCode) return;
  const room = rooms.get(peer.roomCode);
  if (!room) return;

  const stoppedSharerId = peer.isSharing
    ? peer.id
    : (peer.encoder && peer.encoderHostId ? peer.encoderHostId : null);
  connectionLog.ended(peer.id);
  if (stoppedSharerId && (peer.isSharing || room.peers.get(peer.encoderHostId)?.isSharing)) {
    connectionLog.sharerStopped(stoppedSharerId);
  }

  const roomCode = peer.roomCode;
  const key = peer.presenceKey || peer.id;
  const nickname = peer.nickname || 'Anônimo';
  const from = peer.id;
  const clientId = peer.clientId || null;
  const leftChannel = peer.voiceChannelId || null;
  // Expulso não guarda lugar no canal: o lugar é para quem caiu ou deu F5.
  if (!peer.encoder && leftChannel && !kicked) {
    holdVoiceSeat(room, peer, Date.now(), ROOM_EMPTY_GRACE_MS);
    scheduleVoiceHoldExpiry(room);
  }
  peer.voiceChannelId = null;
  room.peers.delete(peer.id);
  if (leftChannel && deleteChannelIfEmpty(room, leftChannel) && room.peers.size > 0) {
    broadcastVoice(room);
  }
  if (!peer.encoder && room.parties?.size) {
    let changed = false;
    for (const [id, party] of room.parties) {
      if (!party.participants.includes(peer.id)) continue;
      changed = true;
      const updated = withParticipant(party, peer.id, false);
      room.parties.set(id, updated);
      if (updated.participants.length === 0) schedulePartyEmptyEnd(room, id);
    }
    if (changed) sendPartyState(room);
  }
  if (peer.encoder) {
    const host = peer.encoderHostId ? room.peers.get(peer.encoderHostId) : null;
    if (host?.isSharing) {
      host.isSharing = false;
      forgetRelayTree(host);
      broadcast(room, { type: 'sharing-stopped', peerId: host.id });
      clearWatchingSharerForViewers(room, host.id);
    }
    if (room.peers.size === 0) scheduleRoomCleanup(room);
    return;
  }
  presence.noteLeave(roomCode, key, () => {
    const current = rooms.get(roomCode);
    if (!current) return;
    if (!Array.isArray(current.history)) current.history = [];
    const entry = appendRoomNotice(current.history, {
      id: `m${nextChatId++}`,
      from,
      nickname,
      notice: 'leave',
      ts: Date.now(),
      clientId,
    });
    broadcastNotice(current, entry);
  });

  // notifica os outros
  broadcast(room, { type: 'peer-left', peerId: peer.id });

  // A árvore era da live que acabou: quem volta à sala começa sem ela.
  forgetRelayTree(peer);
  for (const sharer of room.peers.values()) leaveWebQueue(sharer, peer.id);

  // se quem saiu estava compartilhando, notifica
  if (peer.isSharing) {
    broadcast(room, { type: 'sharing-stopped', peerId: peer.id });
  }
  if (stoppedSharerId) {
    clearWatchingSharerForViewers(room, stoppedSharerId);
  }
  clearStreamPreview(room, peer.id);
  if (peer.encoderHostId) clearStreamPreview(room, peer.encoderHostId);

  // Sala vazia: fica de pé por ROOM_EMPTY_GRACE_MS para o F5 poder reconectar
  // no mesmo código.
  if (room.peers.size === 0) {
    scheduleRoomCleanup(room);
  }

  peer.roomCode = null;
  peer.isSharing = false;
}

/**
 * O app desktop voltou enquanto a conexão antiga dele ainda não caiu aqui: tira a antiga
 * (e o encode dela) antes da entrada, senão a pessoa aparece duas vezes na sala.
 */
function evictStaleSelf(room, peer) {
  for (const old of staleSelves(room.peers, peer)) {
    console.log(`[sala] ${old.id} substituído por ${peer.id} em ${room.code}`);
    removeFromRoom(old);
    peers.delete(old.ws);
    old.ws.terminate();
  }
}

// ── HTTP server ─────────────────────────────────────────
// Erro sem tratamento num pedido (URL torta, banco fora do ar) fecharia o processo com todas as salas.
const handleTurnCredentials = createTurnCredentialsHandler();
const handleProblemReport = createProblemReportHandler();
const httpServer = createServer((req, res) => {
  handleHttp(req, res).catch((error) => {
    console.error('[http] pedido falhou:', error?.message || error);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
});

async function handleHttp(req, res) {
  if (discordOAuth && await discordOAuth.handle(req, res)) return;
  if ((req.url || '').split('?')[0] === '/api/turn/credentials') return handleTurnCredentials(req, res);
  // health check
  const requestPath = (req.url || '').split('?')[0];
  if (requestPath === '/api/problem-report') {
    await handleProblemReport(req, res);
    return;
  }
  const inviteMatch = requestPath.match(/^\/api\/invite\/([A-Za-z0-9_-]{32,64})$/);
  if (inviteMatch) {
    const origin = String(req.headers.origin || '');
    const allowed = [normalizeWebOrigin(process.env.PUBLIC_WEB_URL), 'http://localhost:3000'].map((value) => String(value).replace(/\/+$/, ''));
    if (allowed.includes(origin.replace(/\/+$/, ''))) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
  }
  if (inviteMatch && req.method === 'OPTIONS') {
    const origin = String(req.headers.origin || '');
    const allowed = [normalizeWebOrigin(process.env.PUBLIC_WEB_URL), 'http://localhost:3000'].map((value) => String(value).replace(/\/+$/, ''));
    res.writeHead(204, {
      'Access-Control-Allow-Origin': allowed.includes(origin.replace(/\/+$/, '')) ? origin : 'null',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Max-Age': '600',
      Vary: 'Origin',
    });
    res.end();
    return;
  }
  if (inviteMatch && req.method === 'GET') {
    const record = roomInvites.get(inviteMatch[1]);
    if (!record || record.expiresAt <= Date.now()) {
      roomInvites.delete(inviteMatch[1]);
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Este convite expirou ou já foi usado.' }));
      return;
    }
    const room = rooms.get(record.code);
    if (!room) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'A sala deste convite não está mais disponível.' }));
      return;
    }
    const owner = room.peers.get(room.ownerId);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ nickname: owner?.nickname || 'sala', discordRestricted: room.discordRestricted }));
    return;
  }
  if (inviteMatch && req.method === 'POST') {
    const record = roomInvites.get(inviteMatch[1]);
    if (!record || record.expiresAt <= Date.now()) {
      roomInvites.delete(inviteMatch[1]);
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Este convite expirou ou já foi usado.' }));
      return;
    }
    const room = rooms.get(record.code);
    if (!room) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'A sala deste convite não está mais disponível.' }));
      return;
    }
    if (record.accepting) {
      res.writeHead(409, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Este convite já está sendo aceito.' }));
      return;
    }
    record.accepting = true;
    if (room.discordRestricted) {
      const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      const identity = discordOAuth ? await discordOAuth.validateIdentity(token).catch(() => null) : null;
      const onCall = [...peers.values()].some((peer) => peer.discordUserId === identity?.discordUserId
        && peer.discordGuildId === room.guildId && peer.discordVoiceChannelId === room.voiceChannelId);
      if (!identity || !onCall) {
        record.accepting = false;
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Entre no canal de voz associado a esta sala no Discord para aceitar.' }));
        return;
      }
    }
    roomInvites.delete(inviteMatch[1]);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ code: room.code }));
    return;
  }
  if (requestPath === '/api/link-preview') {
    await handleLinkPreviewRequest(req, res);
    return;
  }
  if (requestPath === '/api/youtube-storyboard') {
    await handleYouTubeStoryboardRequest(req, res);
    return;
  }
  if (requestPath === '/api/vimeo-storyboard') {
    await handleVimeoStoryboardRequest(req, res);
    return;
  }
  if (requestPath === '/stats' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ ...presenceSnapshot(), activeRooms: activeRoomCount() }));
    return;
  }
  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      status: 'ok',
      rooms: rooms.size,
      peers: peers.size,
    }));
    return;
  }
  res.writeHead(404);
  res.end();
}

// ── WebSocket server ────────────────────────────────────
// maxPayload: SDP e ICE cabem em poucos KB; o teto maior permite foto do chat.
const wss = new WebSocketServer({ server: httpServer, maxPayload: CHAT_WS_MAX_PAYLOAD });

wss.on('connection', (ws) => {
  if (peers.size >= MAX_CONNECTIONS) {
    send(ws, { type: 'error', message: 'Servidor lotado. Tente novamente mais tarde.' });
    ws.close();
    return;
  }

  const peerId = `p${nextPeerId++}`;
  /** @type {PeerInfo} */
  const peer = {
    id: peerId,
    ws,
    nickname: '',
    avatarUrl: '',
    clientId: '',
    presenceKey: '',
    roomCode: null,
    isSharing: false,
    isDesktop: false,
    clientVersion: null,
    clientType: 'web',
    encoder: false,
    encoderHostId: null,
    transmissionId: null,
    lastSeen: Date.now(),
    lastChatAt: 0,
    discordUserId: null,
    discordGuildId: null,
    discordVoiceChannelId: null,
    discordFollow: false,
    discordGraceTimer: null,
    micMuted: true,
    deafened: false,
    camOn: false,
    speaking: false,
    watchingSharerId: null,
    watchingSharerIds: new Set(),
    voiceChannelId: null,
    streamAudience: 'room',
  };
  peers.set(ws, peer);
  // O pong do protocolo vem do navegador mesmo com a aba em segundo plano ou o app
  // minimizado (não depende de timer do JavaScript), então conta como sinal de vida.
  ws.on('pong', () => {
    peer.lastSeen = Date.now();
  });
  ws.clientType = 'web';
  console.log(`[peer] conectado: ${peerId}`);
  sendPresenceNow(ws);
  broadcastPresenceStats();

  ws.on('message', (data) => {
    handleMessage(data).catch((error) => {
      console.error(`[peer] mensagem de ${peerId} falhou:`, error?.message || error);
    });
  });

  async function handleMessage(data) {
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }
    // `null` também é JSON válido.
    if (!msg || typeof msg !== 'object') return;

    peer.lastSeen = Date.now();

    switch (msg.type) {
      case 'hello': {
        applyClientType(ws, peer, msg);
        noteClientVersion(peer, msg);
        rejectIfUpdateRequired(ws, msg);
        break;
      }

      case 'create-room-invite': {
        const room = peer.roomCode ? rooms.get(peer.roomCode) : null;
        if (!room) {
          send(ws, { type: 'error', message: 'Entre em uma sala antes de criar um convite.' });
          break;
        }
        for (const [token, invite] of roomInvites) if (invite.expiresAt <= Date.now()) roomInvites.delete(token);
        const token = randomBytes(32).toString('base64url');
        roomInvites.set(token, { code: room.code, expiresAt: Date.now() + 24 * 60 * 60 * 1000 });
        const base = normalizeWebOrigin(process.env.PUBLIC_WEB_URL);
        send(ws, { type: 'room-invite-created', token, url: `${base}/invite/${token}` });
        break;
      }

      // ── O desktop se inscreve no "Seguir o Discord" depois de validar o OAuth ──
      // Com o bot no gateway, o canal vem do Discord; guildId/channelId do cliente (IPC local)
      // só valem quando o gateway não está disponível.
      case 'discord-voice-state': {
        const token = typeof msg.discordSession === 'string' ? msg.discordSession : '';
        if (!peer.isDesktop || !token || !discordStore || !discordOAuth) {
          send(ws, { type: 'error', message: 'O vínculo automático com Discord exige o aplicativo Desktop.' });
          break;
        }
        if (!/^[A-Za-z0-9_-]{40,64}$/.test(token)) break;
        const identity = await discordOAuth.validateIdentity(token).catch(() => null);
        if (!identity) {
          send(ws, { type: 'error', message: 'Conecte novamente sua conta Discord.' });
          break;
        }
        peer.discordUserId = identity.discordUserId;
        if (msg.follow === false) {
          peer.discordFollow = false;
          await applyDiscordVoiceState(peer, null, null);
          break;
        }
        peer.discordFollow = true;
        if (discordVoiceTracker.ready) {
          const state = discordVoiceTracker.get(identity.discordUserId);
          console.log(`[discord] ${peer.id} segue o Discord; em call: ${state ? 'sim' : 'não'}`);
          await applyDiscordVoiceState(peer, state?.guildId ?? null, state?.channelId ?? null);
          break;
        }
        const channelId = typeof msg.channelId === 'string' && /^\d{17,22}$/.test(msg.channelId) ? msg.channelId : null;
        const guildId = typeof msg.guildId === 'string' && /^\d{17,22}$/.test(msg.guildId) ? msg.guildId : null;
        if ((msg.channelId != null && !channelId) || (msg.guildId != null && !guildId) || Boolean(channelId) !== Boolean(guildId)) {
          send(ws, { type: 'error', message: 'O estado de voz recebido do Discord é inválido.' });
          break;
        }
        await applyDiscordVoiceState(peer, guildId, channelId);
        break;
      }

      // ── Criar sala ──
      case 'create-room': {
        noteClientVersion(peer, msg);
        if (rejectIfUpdateRequired(ws, msg)) return;
        const discordProfile = await discordIdentity(msg);
        if (ws.readyState !== ws.OPEN) return;
        if (rooms.size >= MAX_ROOMS) {
          send(ws, { type: 'error', message: 'Limite de salas atingido.' });
          return;
        }
        // sai de sala anterior
        removeFromRoom(peer);

        const code = generateCode();
        applyClientType(ws, peer, msg);
        peer.roomCode = code;
        assignIdentity(peer, msg, discordProfile);

        /** @type {Room} */
        const room = {
          code,
          password: msg.password || null,
          peers: new Map([[peerId, peer]]),
          createdAt: Date.now(),
          history: [],
          emptySince: null,
          cleanupTimer: null,
          voiceChannelId: null,
          ownerId: peerId,
          ownerClientId: peer.clientId || null,
          discordPrivate: false,
          discordRestricted: false,
          discordHoldTimer: null,
          streamPreviews: new Map(),
        };
        rooms.set(code, room);
        const arrival = announceArrival(room, peer);

        send(ws, {
          type: 'room-created',
          code,
          peerId,
          hasPassword: !!room.password,
          isPrivate: roomPrivateFlag(room),
          roomOwner: true,
          relayTree: relayTreeAllowed(),
          nickname: peer.nickname,
          ...(peer.avatarUrl ? { avatarUrl: peer.avatarUrl } : {}),
        });
        send(ws, { type: 'voice-channels', channels: [] });
        sendChannelHistory(room, peer, ROOM_CHAT_CHANNEL);
        if (arrival) send(ws, roomNoticePayload(arrival, peer));
        console.log(`[sala] criada: ${code} por ${peer.nickname}`);
        break;
      }

      // ── Entrar na sala ──
      case 'join-room': {
        noteClientVersion(peer, msg);
        if (rejectIfUpdateRequired(ws, msg)) return;
        const code = (typeof msg.code === 'string' ? msg.code : '').toUpperCase().trim();
        // Antes de procurar a sala: ela pode sumir durante a espera.
        const discordProfile = await discordIdentity(msg);
        if (ws.readyState !== ws.OPEN) return;
        let room = rooms.get(code);
        if (!room && discordStore) {
          const mapping = await discordStore.getVoiceRoomByCode(code).catch(() => null);
          if (mapping) room = restoreVoiceRoom(rooms, code, mapping.voiceChannelId, mapping.guildId);
          // A entrada ainda pode ser recusada: sem prazo, a sala ficaria vazia para sempre.
          holdEmptyDiscordRoom(room);
        }
        if (!room) {
          send(ws, { type: 'error', message: 'Sala não encontrada.' });
          return;
        }
        if (room.password && room.password !== msg.password) {
          send(ws, { type: 'error', message: 'Senha incorreta.' });
          return;
        }
        if (room.discordRestricted) {
          const currentlyInRoomCall = peer.discordUserId === discordProfile?.discordUserId
            && peer.discordGuildId === room.guildId
            && peer.discordVoiceChannelId === room.voiceChannelId;
          if (!discordProfile || !currentlyInRoomCall) {
            send(ws, { type: 'error', message: 'Entre no canal de voz associado a esta sala no Discord.' });
            return;
          }
        }
        {
          const wait = banRemainingMs(room.bans, { id: peer.id, clientId: readClientId(msg.clientId) }, Date.now());
          if (wait > 0) {
            send(ws, { type: 'error', code: 'room-banned', message: `Você foi removido desta sala. Pode voltar em ${formatBanWait(wait)}.` });
            return;
          }
        }
        // O socket pode ter fechado durante as consultas acima. Entrar agora deixaria na sala
        // alguém que nenhum 'close' nem a limpeza de inativos tira mais.
        if (!peers.has(ws)) return;
        // sai de sala anterior
        removeFromRoom(peer);

        assignIdentity(peer, msg, discordProfile);
        applyClientType(ws, peer, msg);
        peer.encoder = readEncoder(msg);
        evictStaleSelf(room, peer);
        peer.roomCode = code;
        if (peer.encoder) {
          peer.encoderHostId = visibleHost(room.peers, peer)?.id ?? null;
        } else if (peer.clientId) {
          for (const other of room.peers.values()) {
            if (!other.encoder || other.clientId !== peer.clientId) continue;
            other.encoderHostId = peer.id;
            if (other.isSharing) peer.isSharing = true;
          }
        }
        room.peers.set(peerId, peer);
        const restoredChannel = peer.encoder ? null : claimVoiceHold(room, peer);
        const arrival = peer.encoder ? null : announceArrival(room, peer);
        // a sala voltou a ter gente: cancela a remoção pendente (F5)
        cancelRoomCleanup(room);

        // envia lista de peers atuais
        const peerList = [];
        for (const p of room.peers.values()) {
          if (p.id !== peerId && !p.encoder) {
            peerList.push(publicPeer(p));
          }
        }

        send(ws, {
          type: 'room-joined',
          code,
          peerId,
          nickname: peer.nickname,
          ...(peer.avatarUrl ? { avatarUrl: peer.avatarUrl } : {}),
          peers: peerList,
          isPrivate: roomPrivateFlag(room),
          discordRoom: room.discordRestricted === true,
          ...discordGuildField(room.discordRestricted ? room.guildId : null),
          voiceChannelId: peer.voiceChannelId || null,
          roomOwner: peerOwnsRoom(room, peer),
          relayTree: relayTreeAllowed(),
        });

        if (!Array.isArray(room.history)) room.history = [];
        adoptChannelOwnership(room, peer);
        send(ws, { type: 'voice-channels', channels: [] });
        sendChannelHistory(room, peer, ROOM_CHAT_CHANNEL);
        if (restoredChannel) {
          broadcast(room, { type: 'peer-updated', peer: publicPeer(peer) });
          broadcastVoice(room);
        }

        if (room.parties?.size && !peer.encoder) {
          claimPartyCreators(room, peer);
          sendPartyState(room, peer);
        }

        if (room.streamPreviews?.size) {
          for (const [fromId, preview] of room.streamPreviews) {
            const sharer = room.peers.get(fromId);
            if (sharer?.isSharing) {
              send(ws, {
                type: 'stream-preview',
                from: fromId,
                dataUrl: preview.dataUrl,
                width: preview.width,
                height: preview.height,
                fps: preview.fps,
              });
            }
          }
        }

        // O encode nativo usa o peer do app. Não entra na lista nem no chat.
        if (!peer.encoder) {
          broadcast(room, {
            type: 'peer-joined',
            peer: announcedPeer(peer),
          }, peerId);
          if (arrival) broadcastNotice(room, arrival, peerId);
          console.log(`[sala] ${peer.nickname} entrou em ${code}`);
        } else {
          console.log(`[sala] encode de ${peer.nickname} ligado a ${peer.encoderHostId || 'ninguém'} em ${code}`);
        }
        break;
      }

      case 'update-profile': {
        if (!peer.roomCode) return;
        // Conta conectada com a pessoa já dentro da sala.
        const discordProfile = await discordIdentity(msg);
        const room = rooms.get(peer.roomCode);
        if (!room) return;
        applyProfileUpdate(peer, msg, discordProfile);
        broadcast(room, { type: 'peer-updated', peer: publicPeer(peer) }, peer.id);
        send(ws, { type: 'peer-updated', peer: publicPeer(peer) });
        break;
      }

      case 'comms-state': {
        if (!peer.roomCode) return;
        const room = rooms.get(peer.roomCode);
        if (!room) return;
        if (typeof msg.micMuted === 'boolean') peer.micMuted = msg.micMuted;
        if (typeof msg.deafened === 'boolean') peer.deafened = msg.deafened;
        if (typeof msg.camOn === 'boolean') peer.camOn = msg.camOn;
        if (typeof msg.speaking === 'boolean') peer.speaking = msg.speaking;
        broadcast(room, {
          type: 'peer-comms-state',
          peerId: peer.id,
          micMuted: peer.micMuted !== false,
          deafened: peer.deafened === true,
          camOn: peer.camOn === true,
          speaking: peer.speaking === true,
        }, peer.id);
        break;
      }

      // ── Sair da sala ──
      case 'leave-room': {
        removeFromRoom(peer);
        send(ws, { type: 'left-room' });
        break;
      }

      // ── Compartilhamento ──
      case 'start-sharing': {
        if (!peer.roomCode) return;
        peer.isSharing = true;
        const requestedTransmissionId = typeof msg.transmissionId === 'string' ? msg.transmissionId.trim() : '';
        peer.transmissionId = /^[a-zA-Z0-9_-]{1,128}$/.test(requestedTransmissionId)
          ? requestedTransmissionId
          : randomBytes(16).toString('hex');
        peer.streamAudience = msg.audience === 'channel' ? 'channel' : 'room';
        const room = rooms.get(peer.roomCode);
        if (!room) break;
        const host = peer.encoder
          ? room.peers.get(peer.encoderHostId || '') || visibleHost(room.peers, peer)
          : null;
        if (host) host.streamAudience = peer.streamAudience;
        releaseBlockedViewers(room);
        broadcast(room, { type: 'peer-updated', peer: publicPeer(host || peer) });
        if (host) {
          peer.encoderHostId = host.id;
          host.isSharing = true;
          host.transmissionId = peer.transmissionId;
          broadcast(room, { type: 'sharing-started', peerId: host.id, nickname: host.nickname, audience: host.streamAudience === 'channel' ? 'channel' : 'room', transmissionId: peer.transmissionId }, peer.id);
        } else {
          broadcast(room, { type: 'sharing-started', peerId: peer.id, nickname: peer.nickname, audience: peer.streamAudience === 'channel' ? 'channel' : 'room', transmissionId: peer.transmissionId }, peer.id);
        }
        console.log(`[share] ${peer.nickname} começou a compartilhar em ${peer.roomCode}`);
        break;
      }

      case 'stop-sharing': {
        if (!peer.roomCode) return;
        peer.isSharing = false;
        peer.streamAudience = 'room';
        const room = rooms.get(peer.roomCode);
        if (!room) break;
        const host = peer.encoder && peer.encoderHostId ? room.peers.get(peer.encoderHostId) : null;
        connectionLog.sharerStopped((host ?? peer).id);
        const stoppedTransmissionId = host?.transmissionId ?? peer.transmissionId ?? undefined;
        if (host) host.streamAudience = 'room';
        peer.transmissionId = null;
        if (host) {
          host.isSharing = false;
          host.transmissionId = null;
          broadcast(room, { type: 'sharing-stopped', peerId: host.id, transmissionId: stoppedTransmissionId }, peer.id);
        } else {
          broadcast(room, { type: 'sharing-stopped', peerId: peer.id, transmissionId: stoppedTransmissionId }, peer.id);
        }
        forgetRelayTree(host ?? peer);
        const stoppedId = host?.id ?? peer.id;
        clearStreamPreview(room, stoppedId);
        clearWatchingSharerForViewers(room, stoppedId);
        break;
      }

      case 'stream-preview': {
        if (!peer.roomCode) return;
        const room = rooms.get(peer.roomCode);
        if (!room) return;
        const dataUrl = typeof msg.dataUrl === 'string' ? msg.dataUrl.trim() : '';
        if (!dataUrl.startsWith('data:image/jpeg;base64,')) return;
        if (dataUrl.length > STREAM_PREVIEW_MAX_BYTES) return;
        const width = Number(msg.width);
        const height = Number(msg.height);
        if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
        const fps = msg.fps == null ? null : Number(msg.fps);
        const safeFps = fps != null && Number.isFinite(fps) ? fps : null;
        const fromId = previewSpeaker(peer, room);
        const sharer = room.peers.get(fromId);
        if (!sharer?.isSharing) return;
        if (!room.streamPreviews) room.streamPreviews = new Map();
        const payload = { dataUrl, width, height, fps: safeFps };
        room.streamPreviews.set(fromId, payload);
        broadcastStreamPreview(room, fromId, payload);
        break;
      }

      // ── Chat da sala ──
      case 'chat-sync': {
        if (!peer.roomCode || typeof msg.channelId !== 'string') return;
        const room = rooms.get(peer.roomCode);
        if (!room) return;
        const channelId = resolveChatChannel(peer, room, msg.channelId);
        if (!channelId) return;
        sendChannelHistory(room, peer, channelId);
        break;
      }

      case 'chat-message': {
        if (!peer.roomCode) return;
        const room = rooms.get(peer.roomCode);
        if (!room) return;

        const text = sanitizeChatText(msg.text);
        const imageDataUrl = readChatImageDataUrl(msg.imageDataUrl);
        const attachment = readChatFileAttachment(msg.attachment);
        if (!text && !imageDataUrl && !attachment) return;
        const channelId = resolveChatChannel(peer, room, msg.channelId);
        if (!channelId) return;
        if (!Array.isArray(room.history)) room.history = [];

        const now = Date.now();
        // rate limit: descarta silenciosamente mensagens enviadas menos de
        // CHAT_RATE_LIMIT_MS após a última do mesmo peer
        if (peer.lastChatAt && now - peer.lastChatAt < CHAT_RATE_LIMIT_MS) {
          peer.lastChatAt = now;
          return;
        }
        peer.lastChatAt = now;

        // clientId: identificador estável do navegador (sessionStorage).
        // Ele sobrevive ao F5, ao contrário do peerId — é o que permite ao
        // cliente reconhecer as próprias mensagens no histórico.
        const clientId = typeof msg.clientId === 'string'
          ? msg.clientId.trim().slice(0, CHAT_CLIENT_ID_MAX_LENGTH)
          : '';

        /** @type {ChatEntry} */
        const entry = {
          id: `m${nextChatId++}`,
          from: peer.id,
          nickname: peer.nickname || 'Anônimo',
          text,
          ts: now,
          clientId: clientId || null,
          ...(peer.avatarUrl ? { avatarUrl: peer.avatarUrl } : {}),
          ...(imageDataUrl ? { imageDataUrl } : {}),
          ...(attachment ? { attachment } : {}),
          channelId,
        };

        // guarda no histórico da sala (últimas 50)
        room.history.push(entry);
        if (room.history.length > CHAT_HISTORY_LIMIT) {
          room.history.splice(0, room.history.length - CHAT_HISTORY_LIMIT);
        }

        const payload = {
          type: 'chat-message',
          from: entry.from,
          nickname: entry.nickname,
          text: entry.text,
          ts: entry.ts,
        };
        if (entry.avatarUrl) payload.avatarUrl = entry.avatarUrl;
        if (entry.imageDataUrl) payload.imageDataUrl = entry.imageDataUrl;
        if (entry.attachment) payload.attachment = entry.attachment;
        payload.channelId = channelId;
        for (const id of chatRecipientIds(room, channelId)) {
          const other = room.peers.get(id);
          if (other?.ws) send(other.ws, { ...payload, clientId: clientIdFor(entry, other) });
        }
        break;
      }

      // ── Sinalização WebRTC (relay) ──
      case 'offer':
      case 'answer':
      case 'ice-candidate': {
        if (!peer.roomCode || !msg.to) return;
        const room = rooms.get(peer.roomCode);
        if (!room) return;
        const target = room.peers.get(msg.to);
        if (!target) return;
        if (msg.type === 'offer' && msg.purpose === 'native-relay'
          && !relayOfferAllowed(room.peers.get(msg.sharerId), relaySpeaker(peer), target.id)) return;
        // Voz, arquivo do chat e watch party falam com o app em si; só o vídeo vai para o encode.
        const dest = signalDestination(room.peers, target, msg.purpose, relaySharerId(msg.sharerId));

        const relay = { type: msg.type, from: msg.purpose === 'party-swarm' ? peer.id : relaySpeaker(peer) };
        if (msg.sdp) relay.sdp = msg.sdp;
        if (msg.candidate) relay.candidate = msg.candidate;
        const linkId = typeof msg.linkId === 'string' ? msg.linkId.slice(0, 128) : '';
        if (linkId) relay.linkId = linkId;
        const transmissionId = typeof msg.transmissionId === 'string' ? msg.transmissionId.slice(0, 128) : '';
        if (transmissionId) relay.transmissionId = transmissionId;
        // Papel da conexão: 'sender' ou 'receiver' valem; qualquer outro valor
        // é descartado e o cliente cai no fallback (aplicar em todas as
        // conexões daquele peer, sem derrubar nenhuma).
        const linkRole = relayLinkRole(msg.linkRole);
        if (linkRole) relay.linkRole = linkRole;
        const purpose = relayPurpose(msg.purpose);
        if (purpose) relay.purpose = purpose;
        const sharerId = relaySharerId(msg.sharerId);
        if (sharerId) relay.sharerId = sharerId;
        send(dest.ws, relay);
        if (!purpose) {
          const sharer = room.peers.get(relay.from);
          if (msg.type === 'offer' && sharer?.isSharing) {
            connectionLog.offered({ linkId, viewer: connectionSide(target), sharer: connectionSide(sharer) });
          }
          connectionLog.signal({ type: msg.type, linkId, fromId: relay.from, toId: target.id, linkRole, sdp: msg.sdp, candidate: msg.candidate });
        }
        break;
      }

      // ── Watch party (várias sessões por sala) ──
      case 'party-start': {
        if (!peer.roomCode || peer.encoder) return;
        const room = rooms.get(peer.roomCode);
        if (!room) return;
        const source = sanitizePartySource(msg.source);
        if (!source) {
          send(ws, { type: 'error', message: 'Fonte de vídeo inválida.', code: 'party-source' });
          return;
        }
        if (!room.parties) room.parties = new Map();
        if ([...room.parties.values()].some((existing) => existing.createdById === peer.id)) {
          send(ws, { type: 'error', message: 'Encerre sua Watch Party atual antes de criar outra.', code: 'party-existing' });
          return;
        }
        if (room.parties.size >= MAX_PARTIES_PER_ROOM) {
          send(ws, { type: 'error', message: 'A sala já tem sessões demais abertas.', code: 'party-source' });
          return;
        }
        const audience = sanitizePartyAudience(msg.audience);
        const sitting = peerVoiceRoom(room, peer);
        const voiceChannel = msg.voiceChannel !== false || (audience === 'channel' && !sitting);
        const joinNow = msg.joinNow !== false || source.kind === 'file';
        const party = createParty({
          partyId: `pt${nextPartyId++}`,
          source,
          byId: peer.id,
          byName: peer.nickname || 'Anônimo',
          now: Date.now(),
          name: sanitizePartyName(msg.name),
          poster: sanitizePartyPoster(msg.poster),
          background: sanitizePartyPoster(msg.background),
          logo: sanitizePartyPoster(msg.logo),
          overview: sanitizePartyOverview(msg.overview),
          createdByClientId: peer.clientId || null,
          voiceChannel,
          audience,
          joinNow,
          admins: msg.admins,
          adminPeerIds: roomMemberIds(room, peer.id),
          adminClientIds: roomClientIds(room),
          viewersCanPlay: msg.viewersCanPlay === true,
          viewersCanQueue: msg.viewersCanQueue === true,
        });
        if (voiceChannel) {
          const channel = ensurePartyChannel(room, peer, party.partyId, party.name || source.title, joinNow);
          if (channel) party.channelId = channel.id;
        } else if (audience === 'channel' && sitting) {
          party.channelId = sitting.id;
        }
        room.parties.set(party.partyId, party);
        if (party.participants.length === 0) schedulePartyEmptyEnd(room, party.partyId);
        peer.lastPartyAt = Date.now();
        console.log(`[party] ${room.code}/${party.partyId}: criada por ${peer.nickname || peer.id} (${source.kind})`);
        sendPartyState(room);
        if (voiceChannel && party.channelId) {
          // Sem "Iniciar agora" o canal aparece na lista e quem criou continua no canal em que já estava.
          if (joinNow) syncVoiceMove(room, peer);
          else broadcastVoice(room);
        }
        break;
      }

      case 'party-control': {
        if (!peer.roomCode || peer.encoder) return;
        const room = rooms.get(peer.roomCode);
        const party = room?.parties?.get(msg.partyId);
        if (!room || !party) return;
        const now = Date.now();
        const tag = `[party] ${room.code}/${party.partyId}: ${peer.nickname || peer.id}`;
        if (now - (peer.lastPartyAt || 0) < PARTY_MIN_CONTROL_GAP_MS) {
          console.log(`${tag} comando descartado (rápido demais)`);
          return;
        }
        if (msg.playing === true && party.playing !== true && !canStartPartyPlayback(party, peer)) {
          console.log(`${tag} play recusado (sem permissão)`);
          return;
        }
        // Ninguém sai do pause enquanto alguém dentro do player ainda está carregando o vídeo.
        if (msg.playing === true && party.playing !== true && !partyEveryoneReady(party)) {
          console.log(`${tag} play recusado (${party.readyPendingIds?.length ?? 0} carregando)`);
          return;
        }
        const steer = canSteerParty(party, peer);
        // Quem não conduz não pausa nem busca. A exceção da live só inicia.
        const starting = !steer && msg.playing === true && party.playing !== true && canStartPartyPlayback(party, peer);
        const command = steer
          ? msg
          : starting
            ? { ...msg, position: partyPositionAt(party, now), playbackRate: party.playbackRate ?? 1 }
            : null;
        if (!command) {
          console.log(`${tag} comando recusado (não conduz a sessão)`);
          return;
        }
        const next = applyControl(party, command, { byId: peer.id, byName: peer.nickname || 'Anônimo', now });
        if (!next) return;
        console.log(`${tag} ${next.playing ? 'play' : 'pause'} em ${next.position.toFixed(1)}s (x${next.playbackRate})`);
        peer.lastPartyAt = now;
        room.parties.set(party.partyId, next);
        sendPartyState(room);
        break;
      }

      case 'party-ready': {
        if (!peer.roomCode || peer.encoder) return;
        const room = rooms.get(peer.roomCode);
        const party = room?.parties?.get(msg.partyId);
        if (!room || !party) return;
        if (msg.ready !== true && msg.ready !== false && msg.ready !== null) return;
        const now = Date.now();
        // O estado vale sempre: descartar um "carregando" liberava o play com o vídeo
        // ainda carregando (o cliente só avisa na mudança). O anti-flood só adia o envio.
        const pending = Array.isArray(party.readyPendingIds) && party.readyPendingIds.includes(peer.id);
        const unblocks = pending && msg.ready !== false;
        const next = setPartyReady(party, peer.id, msg.ready);
        if (next === party) return;
        room.parties.set(party.partyId, next);
        if (unblocks || now - (peer.lastPartyReadyAt || 0) >= PARTY_MIN_CONTROL_GAP_MS) {
          peer.lastPartyReadyAt = now;
          sendPartyState(room);
        } else if (!room.partyReadyFlush) {
          room.partyReadyFlush = setTimeout(() => {
            room.partyReadyFlush = null;
            if (rooms.get(room.code) === room) sendPartyState(room);
          }, PARTY_MIN_CONTROL_GAP_MS);
        }
        break;
      }

      case 'party-join':
      case 'party-leave': {
        if (!peer.roomCode || peer.encoder) return;
        const room = rooms.get(peer.roomCode);
        const party = room?.parties?.get(msg.partyId);
        if (!room || !party) return;
        const joinTag = `[party] ${room.code}/${party.partyId}: ${peer.nickname || peer.id}`;
        if (msg.type === 'party-join' && denyPartyReturn(ws, partyReturnWait(room, party, peer, Date.now()))) {
          console.log(`${joinTag} entrada recusada (expulso/banido)`);
          return;
        }
        if (msg.type === 'party-join' && party.audience === 'channel') {
          const channel = partyAudienceChannel(room, party);
          if (!channel || peer.voiceChannelId !== channel.id) {
            console.log(`${joinTag} entrada recusada (fora do canal da sessão)`);
            return;
          }
        }
        console.log(`${joinTag} ${msg.type === 'party-join' ? 'entrou' : 'saiu'}`);
        const current = room.parties.get(party.partyId) ?? party;
        const updated = withParticipant(current, peer.id, msg.type === 'party-join');
        room.parties.set(party.partyId, updated);
        if (msg.type === 'party-join') clearPartyEmptyTimer(room, party.partyId);
        else if (updated.participants.length === 0) schedulePartyEmptyEnd(room, party.partyId);
        sendPartyState(room);
        if (msg.type === 'party-join' && party.voiceChannel !== false && ensurePartyChannel(room, peer, party.partyId, party.name || party.source?.title)) {
          syncVoiceMove(room, peer);
        }
        break;
      }

      case 'party-queue-add': {
        if (!peer.roomCode || peer.encoder) return;
        const room = rooms.get(peer.roomCode);
        const party = room?.parties?.get(msg.partyId);
        if (!room || !party || !party.participants.includes(peer.id)) return;
        if (!canEditPartyQueue(party, peer.id)) {
          send(ws, { type: 'error', message: 'Você não pode mexer na fila desta sessão.', code: 'party-queue' });
          return;
        }
        const now = Date.now();
        if (now - (peer.lastPartyAt || 0) < PARTY_MIN_CONTROL_GAP_MS) return;
        const source = sanitizePartySource(msg.source);
        if (!source || source.kind === 'file' || source.kind === 'url') {
          send(ws, { type: 'error', message: 'Essa fonte não pode entrar na fila.', code: 'party-queue' });
          return;
        }
        const art = sanitizePartyQueueArt(msg.art);
        const item = {
          id: `q${nextPartyQueueItemId++}`,
          source,
          ...(art ? { art } : {}),
          addedById: peer.id,
          addedByName: peer.nickname || 'Anônimo',
          addedAt: now,
        };
        const next = addPartyQueueItem(party, item, msg.position === 'next' ? 'next' : 'end');
        if (!next) {
          send(ws, { type: 'error', message: 'A fila atingiu o limite de 50 itens.', code: 'party-queue' });
          return;
        }
        peer.lastPartyAt = now;
        room.parties.set(party.partyId, next);
        sendPartyState(room);
        break;
      }

      case 'party-queue-remove':
      case 'party-queue-move':
      case 'party-queue-clear': {
        if (!peer.roomCode || peer.encoder) return;
        const room = rooms.get(peer.roomCode);
        const party = room?.parties?.get(msg.partyId);
        if (!room || !party || !party.participants.includes(peer.id)) return;
        if (!canEditPartyQueue(party, peer.id)) {
          send(ws, { type: 'error', message: 'Você não pode mexer na fila desta sessão.', code: 'party-queue' });
          return;
        }
        const now = Date.now();
        if (now - (peer.lastPartyAt || 0) < PARTY_MIN_CONTROL_GAP_MS) return;
        let next = null;
        if (msg.type === 'party-queue-remove') next = removePartyQueueItem(party, msg.itemId);
        if (msg.type === 'party-queue-move') next = movePartyQueueItem(party, msg.itemId, Number(msg.toIndex));
        if (msg.type === 'party-queue-clear') next = clearPartyQueue(party);
        if (!next) return;
        peer.lastPartyAt = now;
        if (msg.type !== 'party-queue-move') {
          peer.partyQueueUndo = { partyId: party.partyId, at: now, removed: removedPartyQueueItems(party, next) };
        }
        room.parties.set(party.partyId, next);
        sendPartyState(room);
        break;
      }

      // Desfaz a última retirada desta pessoa (um item ou a fila toda).
      case 'party-queue-undo': {
        const undo = peer.partyQueueUndo;
        const room = peer.roomCode ? rooms.get(peer.roomCode) : null;
        const party = room?.parties?.get(msg.partyId);
        if (!room || !party || !undo || undo.partyId !== party.partyId) return;
        if (!party.participants.includes(peer.id) || !canEditPartyQueue(party, peer.id)) return;
        peer.partyQueueUndo = null;
        if (Date.now() - undo.at > PARTY_QUEUE_UNDO_MS) return;
        const next = restorePartyQueueItems(party, undo.removed);
        if (!next) return;
        room.parties.set(party.partyId, next);
        sendPartyState(room);
        break;
      }

      case 'party-source-subtitles': {
        if (!peer.roomCode || peer.encoder) return;
        const room = rooms.get(peer.roomCode);
        const party = room?.parties?.get(msg.partyId);
        if (!room || !party) return;
        const now = Date.now();
        if (now - (peer.lastPartyAt || 0) < PARTY_MIN_CONTROL_GAP_MS) return;
        const next = addPartySourceSubtitles(party, msg, peer.id);
        if (!next) return;
        peer.lastPartyAt = now;
        room.parties.set(party.partyId, next);
        sendPartyState(room);
        break;
      }

      case 'party-subtitle-timing': {
        if (!peer.roomCode || peer.encoder) return;
        const room = rooms.get(peer.roomCode);
        const party = room?.parties?.get(msg.partyId);
        if (!room || !party) return;
        // Só o primeiro ajuste de cada vídeo passa: não precisa de intervalo entre mensagens.
        const next = setPartySubtitleTiming(party, msg, peer.id);
        if (!next) return;
        room.parties.set(party.partyId, next);
        sendPartyState(room);
        break;
      }

      case 'party-replace-source': {
        if (!peer.roomCode || peer.encoder) return;
        const room = rooms.get(peer.roomCode);
        const party = room?.parties?.get(msg.partyId);
        const source = sanitizePartySource(msg.source);
        if (!room || !party || !source) return;
        const now = Date.now();
        if (now - (peer.lastPartyAt || 0) < PARTY_MIN_CONTROL_GAP_MS) return;
        const next = replacePartySource(party, source, {
          byId: peer.id,
          byName: peer.nickname || 'Anônimo',
          now,
          overview: sanitizePartyOverview(msg.overview),
        });
        if (!next) return;
        peer.lastPartyAt = now;
        room.parties.set(party.partyId, next);
        sendPartyState(room);
        break;
      }

      case 'party-queue-play': {
        if (!peer.roomCode || peer.encoder) return;
        const room = rooms.get(peer.roomCode);
        const party = room?.parties?.get(msg.partyId);
        if (!room || !party || !canManagePartyQueue(party, peer.id) || !party.participants.includes(peer.id)) return;
        const now = Date.now();
        if (now - (peer.lastPartyAt || 0) < PARTY_MIN_CONTROL_GAP_MS) return;
        const next = playPartyQueueItem(
          party,
          { itemId: msg.itemId, expectedSeq: msg.expectedSeq },
          { byId: peer.id, byName: peer.nickname || 'Anônimo', now },
        );
        if (!next) return;
        peer.lastPartyAt = now;
        room.parties.set(party.partyId, next);
        sendPartyState(room);
        watchQueueStart(room, party.partyId);
        retitlePartyAfterQueue(room, next);
        break;
      }

      case 'party-queue-next':
      case 'party-queue-ended': {
        if (!peer.roomCode || peer.encoder) return;
        const room = rooms.get(peer.roomCode);
        const party = room?.parties?.get(msg.partyId);
        if (!room || !party || !party.participants.includes(peer.id)) return;
        if (msg.type === 'party-queue-next' && !canAdvancePartyQueue(party, peer.id, msg.expectedSeq)) return;
        const now = Date.now();
        // O avanço automático é protegido por expectedSeq; vários clientes podem
        // reportar o mesmo fim e somente o primeiro comando será aplicado.
        if (msg.type === 'party-queue-next' && now - (peer.lastPartyAt || 0) < PARTY_MIN_CONTROL_GAP_MS) return;
        const finish = {
          expectedSeq: msg.expectedSeq,
          position: msg.position,
        };
        const actor = { byId: peer.id, byName: peer.nickname || 'Anônimo', now };
        const next = msg.type === 'party-queue-ended'
          ? finishPartyPlayback(party, finish, actor)
          : advancePartyQueue(party, finish, actor);
        if (!next) return;
        if (msg.type === 'party-queue-next') peer.lastPartyAt = now;
        room.parties.set(party.partyId, next);
        sendPartyState(room);
        if (next.source !== party.source) {
          watchQueueStart(room, party.partyId);
          retitlePartyAfterQueue(room, next);
        }
        break;
      }

      case 'party-end': {
        if (!peer.roomCode || peer.encoder) return;
        const room = rooms.get(peer.roomCode);
        const party = room?.parties?.get(msg.partyId);
        if (!room || !party || !canEndParty(party, peer, room.peers)) return;
        console.log(`[party] ${room.code}/${party.partyId}: encerrada por ${peer.nickname || peer.id}`);
        clearPartyEmptyTimer(room, party.partyId);
        room.parties.delete(msg.partyId);
        clearPartyEmptyTimer(room, msg.partyId);
        room.partyBans?.delete(msg.partyId);
        const released = releasePartyChannel(room, msg.partyId);
        sendPartyState(room);
        if (released) broadcastVoice(room);
        break;
      }

      // Telemetria e plano são opcionais. Cliente antigo cai no `default`.
      case 'peer-telemetry': {
        if (!peer.roomCode) return;
        const room = rooms.get(peer.roomCode);
        if (!room) return;
        const summary = summarizeTelemetry(msg);
        if (!summary) return;
        for (const target of telemetryTargets(room.peers.values(), peer.id)) {
          send(target.ws, { type: 'peer-telemetry', from: peer.id, ...summary });
        }
        break;
      }

      case 'relay-plan': {
        if (!peer.roomCode) return;
        const room = rooms.get(peer.roomCode);
        if (!room) return;
        const plan = summarizePlan(msg);
        if (!plan || !peer.isSharing) return;
        peer.webTreeSlots = relayTreeAllowed() ? readWebTreeSlots(msg.webTreeSlots) : 0;
        peer.relayParents = new Map(plan.hops.map((hop) => [hop.peerId, hop.parentId]));
        broadcast(room, { type: 'relay-plan', from: peer.id, ...plan }, peer.id);
        break;
      }

      // ── Solicitar stream ──
      case 'request-stream': {
        if (!peer.roomCode || !msg.sharerId) return;
        const room = rooms.get(peer.roomCode);
        if (!room) return;
        const sharer = room.peers.get(msg.sharerId);
        if (!sharer) return;
        if (!canWatchStream(sharer, peer)) {
          send(ws, {
            type: 'stream-channel-blocked',
            sharerId: sharer.id,
            message: 'Essa transmissão é só para quem está no mesmo canal de voz.',
          });
          return;
        }
        if (!peer.isDesktop && !watchedSharerIds(peer).has(sharer.id)) {
          const seats = webSeats(room, sharer);
          if (!claimWebSeat(sharer, peer.id, seats)) {
            send(ws, {
              type: 'stream-web-limit',
              sharerId: sharer.id,
              limit: seats.limit,
              message: 'Abra pelo app ou aguarde: quando abrir uma vaga, você entra sozinho, na ordem de chegada.',
            });
            return;
          }
        }
        rememberWatch(peer, sharer.id);
        broadcast(room, { type: 'peer-updated', peer: publicPeer(peer) });
        const dest = encoderFor(room.peers, sharer.id) || sharer;
        const linkId = randomBytes(16).toString('hex');
        send(dest.ws, {
          type: 'stream-requested',
          from: peer.id,
          nickname: peer.nickname,
          transmissionId: sharer.transmissionId ?? dest.transmissionId ?? undefined,
          linkId,
        });
        connectionLog.requested({ linkId, viewer: connectionSide(peer), sharer: connectionSide(sharer) });
        const voiceChannel = sharer.voiceChannelId ? room.voiceChannels?.get(sharer.voiceChannelId) : null;
        const liveChannel = voiceChannel && voiceChannel.kind !== 'away' ? voiceChannel.id : null;
        if (liveChannel && liveChannel !== (peer.voiceChannelId || null)) {
          sendChannelHistory(room, peer, liveChannel);
        } else if (!liveChannel) {
          sendChannelHistory(room, peer, liveChatChannelId(sharer.id));
        }
        break;
      }

      case 'leave-web-queue': {
        const room = peer.roomCode ? rooms.get(peer.roomCode) : null;
        leaveWebQueue(room?.peers.get(msg.sharerId), peer.id);
        break;
      }

      case 'stop-watching': {
        if (!peer.roomCode || !msg.sharerId) return;
        const room = rooms.get(peer.roomCode);
        if (!room) return;
        const sharer = room.peers.get(msg.sharerId);
        if (!sharer) return;
        if (watchedSharerIds(peer).has(sharer.id)) {
          forgetWatch(peer, sharer.id);
          broadcast(room, { type: 'peer-updated', peer: publicPeer(peer) });
        }
        connectionLog.ended(peer.id, sharer.id);
        const dest = encoderFor(room.peers, sharer.id) || sharer;
        send(dest.ws, { type: 'stop-watching', from: peer.id });
        break;
      }

      // Aviso do espectador: a imagem chegou ou não. Só vai para o diário; não responde nem repassa nada.
      case 'watch-result': {
        if (!peer.roomCode || peer.encoder || typeof msg.sharerId !== 'string') return;
        const room = rooms.get(peer.roomCode);
        const sharer = room?.peers.get(msg.sharerId);
        if (!sharer || sharer.id === peer.id) return;
        connectionLog.reported({
          viewer: connectionSide(peer),
          sharer: connectionSide(sharer),
          outcome: msg.outcome,
          elapsedMs: msg.elapsedMs,
          ice: msg.ice,
          localRoute: msg.localRoute,
          remoteRoute: msg.remoteRoute,
          viaRelayPeer: msg.viaRelayPeer,
        });
        break;
      }

      // Rota medida de novo 15 s depois da imagem: só vai para o diário; não responde nem repassa.
      case 'watch-route': {
        if (!peer.roomCode || peer.encoder || typeof msg.sharerId !== 'string') return;
        const room = rooms.get(peer.roomCode);
        const sharer = room?.peers.get(msg.sharerId);
        if (!sharer || sharer.id === peer.id) return;
        connectionLog.routeLater({
          viewer: connectionSide(peer),
          sharer: connectionSide(sharer),
          localRoute: msg.localRoute,
          remoteRoute: msg.remoteRoute,
          viaRelayPeer: msg.viaRelayPeer,
        });
        break;
      }

      case 'voice-channel-create': {
        if (!peer.roomCode || peer.encoder) return;
        const room = rooms.get(peer.roomCode);
        if (!room) return;
        const name = sanitizeChannelName(msg.name);
        if (!name) return;
        if (aloneInVoiceChannel(room, peer)) return;
        const same = emptyVoiceChannelNamed(room, name);
        if (same) {
          const move = movePeerToChannel(room, peer, same.id);
          if (move.moved) syncVoiceMove(room, peer);
          return;
        }
        const channel = createVoiceChannel(room, {
          name,
          kind: 'voice',
          ownerId: peer.id,
          ownerClientId: peer.clientId || null,
        });
        if (!channel) return;
        movePeerToChannel(room, peer, channel.id);
        syncVoiceMove(room, peer);
        break;
      }

      case 'voice-channel-rename': {
        if (!peer.roomCode || peer.encoder) return;
        const room = rooms.get(peer.roomCode);
        if (!room) return;
        const channelId = typeof msg.channelId === 'string' ? msg.channelId : '';
        const channel = room.voiceChannels?.get(channelId);
        if (!peerOwnsChannel(channel, peer)) return;
        if (!renameVoiceChannel(room, channelId, msg.name)) return;
        broadcastVoice(room);
        break;
      }

      case 'voice-channel-join': {
        if (!peer.roomCode || peer.encoder) return;
        const room = rooms.get(peer.roomCode);
        if (!room) return;
        const requested = typeof msg.channelId === 'string' ? msg.channelId : null;
        const target = requested ? room.voiceChannels?.get(requested) : null;
        if (target?.kind === 'party' && target.partyId) {
          const session = room.parties?.get(target.partyId);
          const wait = session
            ? partyReturnWait(room, session, peer, Date.now())
            : banRemainingMs(room.partyBans?.get(target.partyId), peer, Date.now());
          if (denyPartyReturn(ws, wait)) return;
        }
        movePeerToChannel(room, peer, requested);
        syncVoiceMove(room, peer);
        break;
      }

      // ── Expulsar da sala (só o dono) ──
      case 'room-kick': {
        if (!peer.roomCode || peer.encoder) return;
        const room = rooms.get(peer.roomCode);
        const target = room?.peers.get(msg.peerId);
        const minutes = sanitizeKickMinutes(msg.minutes);
        if (!room || !target || target.encoder || target.id === peer.id || minutes === null) return;
        if (!peerOwnsRoom(room, peer)) return;
        if (!room.bans) room.bans = new Map();
        addBan(room.bans, target, minutes, Date.now());
        // O app de quem sai leva junto a transmissão nativa (conexão separada de encoder).
        for (const other of [...room.peers.values()]) {
          if (other.encoder && other.encoderHostId === target.id) {
            send(other.ws, { type: 'room-kicked', minutes });
            removeFromRoom(other, { kicked: true });
            other.roomCode = null;
          }
        }
        send(target.ws, { type: 'room-kicked', minutes, by: peer.nickname || 'O dono da sala' });
        removeFromRoom(target, { kicked: true });
        target.roomCode = null;
        console.log(`[sala] ${peer.roomCode}: ${target.nickname} removido por ${peer.nickname} (${minutes} min)`);
        break;
      }

      case 'party-access': {
        if (!peer.roomCode || peer.encoder) return;
        const room = rooms.get(peer.roomCode);
        const party = room?.parties?.get(msg.partyId);
        if (!room || !party || !canEditPartyAccess(party, peer)) return;
        const next = applyPartyAccess(party, msg);
        if (!next || next === party) return;
        room.parties.set(party.partyId, next);
        sendPartyState(room);
        break;
      }

      case 'party-admins': {
        if (!peer.roomCode || peer.encoder) return;
        const room = rooms.get(peer.roomCode);
        const party = room?.parties?.get(msg.partyId);
        if (!room || !party || !peerOwnsParty(party, peer)) return;
        const allowed = roomMemberIds(room, party.createdById || peer.id);
        for (const admin of party.admins || []) if (admin?.peerId) allowed.add(admin.peerId);
        const next = assignPartyAdmins(party, msg.admins, allowed, roomClientIds(room));
        if (!next) return;
        room.parties.set(party.partyId, next);
        sendPartyState(room);
        break;
      }

      case 'party-kick': {
        if (!peer.roomCode || peer.encoder) return;
        const room = rooms.get(peer.roomCode);
        const party = room?.parties?.get(msg.partyId);
        const target = room?.peers.get(msg.peerId);
        const order = readPartyKick(msg);
        if (!room || !party || !target || target.encoder || target.id === peer.id || !order) return;
        const host = peerOwnsParty(party, peer);
        if (!host && !canKickPartyViewer(party, peer.id)) return;
        if (peerOwnsParty(party, target)) return;
        if (!host && partyAdmin(party, target.id)) return;
        const now = Date.now();
        if (!order.ban) addBan(partyBans(room, party.partyId), target, order.minutes, now);
        const kicked = withParticipant(applyPartyKick(party, target, { ...order, now }), target.id, false);
        room.parties.set(party.partyId, kicked);
        const channel = findChannelByKind(room, 'party', party.partyId);
        send(target.ws, {
          type: 'party-kicked',
          partyId: party.partyId,
          minutes: order.ban ? -1 : order.minutes,
          ...(order.ban ? { ban: true } : {}),
          by: peer.nickname || (host ? 'O anfitrião' : 'Um administrador'),
        });
        sendPartyState(room);
        if (channel && target.voiceChannelId === channel.id) {
          movePeerToChannel(room, target, null);
          syncVoiceMove(room, target);
        }
        const action = order.ban ? 'banido' : `expulso (${order.minutes} min)`;
        console.log(`[sessão] ${party.partyId}: ${target.nickname || target.id} ${action} por ${peer.nickname || peer.id}`);
        break;
      }

      // ── Heartbeat ──
      case 'heartbeat': {
        send(ws, { type: 'heartbeat-ack', serverNow: Date.now() });
        break;
      }

      default:
        break;
    }
  }

  ws.on('close', () => {
    removeFromRoom(peer);
    peers.delete(ws);
    broadcastPresenceStats();
    console.log(`[peer] desconectado: ${peerId}`);
  });

  ws.on('error', () => {
    removeFromRoom(peer);
    peers.delete(ws);
    broadcastPresenceStats();
  });
});

// ── Limpeza de peers inativos ───────────────────────────
// A cada ciclo, quem respondeu recebe um ping de protocolo; quem ficou PEER_TTL sem
// mensagem nem pong sai da sala. `terminate()` e não `close()`: num socket morto o
// close fica esperando a resposta do outro lado, que nunca chega.
setInterval(() => {
  const now = Date.now();
  for (const [ws, peer] of peers) {
    if (now - peer.lastSeen > PEER_TTL) {
      console.log(`[gc] removendo peer inativo: ${peer.id}`);
      removeFromRoom(peer);
      peers.delete(ws);
      broadcastPresenceStats();
      ws.terminate();
      continue;
    }
    try {
      ws.ping();
    } catch {
      // socket já fechando: o evento 'close' faz a limpeza
    }
  }
}, HEARTBEAT_INTERVAL);

// ── Start ───────────────────────────────────────────────
httpServer.listen(PORT, () => {
  console.log(`\n  🍺 Telinha do Botecão - Servidor de Sinalização`);
  console.log(`  ➜ Rodando em http://localhost:${PORT}`);
  console.log(`  ➜ Health check: http://localhost:${PORT}/health\n`);
});

/** Campo com nome e foto do servidor do Discord; some quando o bot não o conhece. */
function discordGuildField(guildId) {
  const guild = guildId ? discordVoiceTracker.guild(guildId) : null;
  return guild ? { discordGuild: guild } : {};
}

/**
 * Aplica a call atual do Discord a um peer: dentro de um canal, manda a sala do canal; fora, avisa e,
 * numa sala Discord, tira o peer depois de DISCORD_VOICE_GRACE_MS.
 */
async function applyDiscordVoiceState(peer, guildId, channelId) {
  const ws = peer.ws;
  peer.discordGuildId = guildId;
  peer.discordVoiceChannelId = channelId;
  if (!channelId || !guildId) {
    send(ws, { type: 'discord-follow-room', code: null });
    const room = peer.roomCode ? rooms.get(peer.roomCode) : null;
    if (room?.discordRestricted && !peer.discordGraceTimer) {
      const roomCode = room.code;
      peer.discordGraceTimer = setTimeout(() => {
        peer.discordGraceTimer = null;
        if (peer.roomCode !== roomCode || peer.discordVoiceChannelId) return;
        console.log(`[discord] ${peer.nickname} ficou 10 s fora da call; encerrando sala ${roomCode}`);
        removeFromRoom(peer);
        send(peer.ws, { type: 'left-room' });
      }, DISCORD_VOICE_GRACE_MS);
      peer.discordGraceTimer.unref?.();
    }
    return;
  }
  if (peer.discordGraceTimer) clearTimeout(peer.discordGraceTimer);
  peer.discordGraceTimer = null;
  try {
    const room = await ensureDiscordVoiceRoom(guildId, channelId);
    // Outra mudança de canal pode ter chegado enquanto a sala era criada.
    if (peer.discordVoiceChannelId !== channelId) return;
    send(ws, { type: 'discord-follow-room', code: room.code, ...discordGuildField(guildId) });
  } catch (error) {
    send(ws, { type: 'error', message: error?.message || 'Não foi possível vincular a sala Discord.' });
  }
}

/** Mudança de canal vista pelo bot: chega a todo desktop inscrito daquele usuário. */
function onDiscordVoiceChange(discordUserId, state) {
  if (!discordStore) return;
  for (const peer of peers.values()) {
    if (!peer.discordFollow || peer.discordUserId !== discordUserId) continue;
    console.log(`[discord] ${peer.id} ${state ? 'entrou/trocou de canal' : 'saiu da call'}`);
    void applyDiscordVoiceState(peer, state?.guildId ?? null, state?.channelId ?? null);
  }
}

function startDiscordGateway() {
  const token = process.env.DISCORD_BOT_TOKEN?.trim();
  if (!token) {
    console.warn('[discord] gateway desativado: DISCORD_BOT_TOKEN não configurado; "Seguir o Discord" depende do IPC local');
    return;
  }
  createDiscordGateway({
    token,
    onDispatch: (type, data) => {
      if (type === 'READY') console.log(`[discord] gateway pronto (${data?.guilds?.length ?? 0} servidores)`);
      discordVoiceTracker.apply(type, data);
    },
    onStatus: (up) => { if (!up) discordVoiceTracker.reset(); },
  }).start();
}
startDiscordGateway();

/** Cria/reutiliza sala vinculada a guild + canal do canal de voz. */
async function ensureDiscordVoiceRoom(guildId, channelId) {
  const storedCode = await discordStore.getVoiceRoom(guildId, channelId);
  if (storedCode) {
    const restored = restoreVoiceRoom(rooms, storedCode, channelId, guildId);
    if (restored) {
      holdEmptyDiscordRoom(restored);
      return restored;
    }
  }
  const alreadyPresent = [...rooms.values()].find((room) => room.guildId === guildId && room.voiceChannelId === channelId);
  if (alreadyPresent) return alreadyPresent;
  if (rooms.size >= MAX_ROOMS) throw new Error('Limite de salas atingido.');
  const { room, created } = ensureVoiceRoom(rooms, channelId, guildId);
  if (created) {
    await discordStore.saveVoiceRoom(guildId, channelId, room.code);
    holdEmptyDiscordRoom(room);
  }
  return room;
}

async function initializeDiscordIntegration() {
  if (!process.env.DATABASE_URL) {
    console.warn('[discord] integração OAuth desativada: DATABASE_URL não configurada');
    return;
  }
  try {
    discordStore = createDiscordStore(process.env.DATABASE_URL);
    await discordStore.initialize();
    discordOAuth = createDiscordOAuth({
      store: discordStore,
      webOrigin: process.env.PUBLIC_WEB_URL,
    });
  } catch (error) {
    const nested = Array.isArray(error?.errors) ? error.errors.map((item) => item?.message).filter(Boolean) : [];
    const detail = [error?.message, ...nested].filter(Boolean).join('; ') || error?.code || 'erro sem mensagem';
    console.error('[discord] integração não iniciou:', detail);
  }
}
void initializeDiscordIntegration();
