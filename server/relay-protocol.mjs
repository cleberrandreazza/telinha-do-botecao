/**
 * Campos opcionais do relay. Clientes antigos omitem tudo isto e seguem
 * no WebRTC direto. Nada aqui é obrigatório para entrar na sala.
 */

const PEER_ID_MAX = 64;
/** Filhos por nó relay (o mesmo teto de `ai_router.rs`). */
const RELAY_CHILDREN_MAX = 3;
/** Vagas para navegador que um plano pode anunciar (o mesmo teto de `ai_router.rs`). */
const WEB_TREE_SLOTS_MAX = 48;

/** Vagas para navegador atrás de quem repassa, contadas pelo app de quem transmite. */
export function readWebTreeSlots(value) {
  return Number.isInteger(value) && value >= 0 && value <= WEB_TREE_SLOTS_MAX ? value : 0;
}

/**
 * Navegadores que cabem na live: os que quem transmite atende direto mais as vagas da árvore. O
 * número vem do app; daqui sai o teto do que as pessoas no app conseguiriam repassar.
 */
export function webViewerLimit(sharer, directLimit, desktopViewers) {
  const possible = RELAY_CHILDREN_MAX * Math.max(0, desktopViewers || 0);
  return directLimit + Math.min(readWebTreeSlots(sharer?.webTreeSlots), possible);
}

/** Só quem transmite usa a carga dos outros. Repassar a todos crescia com o quadrado da sala. */
export function telemetryTargets(peers, fromId) {
  return [...peers].filter((peer) => peer.id !== fromId && peer.isSharing === true && !peer.encoder);
}

/** Freio de emergência: `RELAY_TREE=off` no painel desliga a árvore nos apps sem publicar outro exe. */
export function relayTreeAllowed(env = process.env) {
  return String(env.RELAY_TREE ?? '').trim().toLowerCase() !== 'off';
}

/**
 * Só o pai que o plano de quem transmite deu a esta pessoa pode oferecer vídeo a ela. Sem isto,
 * qualquer um na sala punha a própria imagem no lugar da live.
 */
export function relayOfferAllowed(sharer, fromId, toId) {
  if (!sharer) return false;
  return sharer.id === fromId || sharer.relayParents?.get(toId) === fromId;
}

export function readIsDesktop(value) {
  return value === true;
}

const DATA_IMAGE_AVATAR_MAX = 32 * 1024;

function readDataImageAvatar(value) {
  if (typeof value !== 'string' || value.length > DATA_IMAGE_AVATAR_MAX) return '';
  if (
    value.startsWith('data:image/jpeg;base64,')
    || value.startsWith('data:image/webp;base64,')
  ) {
    return value;
  }
  return '';
}

export function readAvatarUrl(value) {
  if (typeof value !== 'string') return '';
  const dataImage = readDataImageAvatar(value);
  if (dataImage) return dataImage;
  if (value.length > 200) return '';
  if (
    value.startsWith('https://cdn.discordapp.com/avatars/')
    || value.startsWith('https://cdn.discordapp.com/embed/avatars/')
  ) return value;
  return '';
}

export function publicPeer(peer) {
  const result = {
    id: peer.id,
    nickname: peer.nickname,
    isSharing: !!peer.isSharing,
    isDesktop: peer.isDesktop === true,
    micMuted: peer.micMuted !== false,
    camOn: peer.camOn === true,
    speaking: peer.speaking === true,
    watchingSharerId: peer.watchingSharerId || null,
    voiceChannelId: peer.voiceChannelId || null,
    streamAudience: peer.streamAudience === 'channel' ? 'channel' : 'room',
  };
  const avatarUrl = readAvatarUrl(peer.avatarUrl);
  if (avatarUrl) result.avatarUrl = avatarUrl;
  return result;
}

/** Aviso de entrada: não inventa `isSharing`, só anuncia a capacidade nova. */
export function announcedPeer(peer) {
  const result = {
    id: peer.id,
    nickname: peer.nickname,
    isDesktop: peer.isDesktop === true,
    watchingSharerId: peer.watchingSharerId || null,
    voiceChannelId: peer.voiceChannelId || null,
  };
  const avatarUrl = readAvatarUrl(peer.avatarUrl);
  if (avatarUrl) result.avatarUrl = avatarUrl;
  return result;
}

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function summarizeTelemetry(msg) {
  if (!msg || typeof msg !== 'object') return null;
  const rttMs = finite(msg.rttMs);
  const jitterMs = finite(msg.jitterMs);
  const loss = finite(msg.loss);
  const uploadKbps = finite(msg.uploadKbps);
  const cpuPercent = finite(msg.cpuPercent);
  if (rttMs === null || jitterMs === null || loss === null || uploadKbps === null || cpuPercent === null) {
    return null;
  }
  const children = finite(msg.activeChildren);
  const loopGapMs = finite(msg.loopGapMs);
  const relayFailedLinks = relayLinkPairs(msg.relayFailedLinks);
  const relayReadyLinks = relayLinkPairs(msg.relayReadyLinks);
  const relayVideoSharerIds = relayVideoSharers(msg.relayVideoSharerIds);
  const relayNodeSharerId = peerIdOrNull(msg.relayNodeSharerId);
  return {
    rttMs,
    jitterMs,
    loss,
    uploadKbps,
    cpuPercent,
    // Ausente quando o app não mediu: zero diria que o laço está em dia.
    ...(loopGapMs !== null && loopGapMs > 0 ? { loopGapMs } : {}),
    activeChildren: Math.max(0, Math.min(RELAY_CHILDREN_MAX, Math.floor(children ?? 0))),
    isDesktop: msg.isDesktop === true,
    isCurrentlyBroadcasting: msg.isCurrentlyBroadcasting === true,
    activeRelayedStreams: Math.max(0, Math.min(255, Math.floor(finite(msg.activeRelayedStreams) ?? 0))),
    ...(finite(msg.relayProtocol) !== null ? { relayProtocol: msg.relayProtocol } : {}),
    ...(msg.relayOptOut === true ? { relayOptOut: true } : {}),
    ...(relayFailedLinks.length > 0 ? { relayFailedLinks } : {}),
    ...(relayReadyLinks.length > 0 ? { relayReadyLinks } : {}),
    ...(relayVideoSharerIds.length > 0 ? { relayVideoSharerIds } : {}),
    ...(relayNodeSharerId ? { relayNodeSharerId } : {}),
  };
}

const RELAY_FAILED_MAX = 8;

/** Lives com vídeo chegando agora pela árvore a este espectador. */
function relayVideoSharers(value) {
  if (!Array.isArray(value)) return [];
  const ids = [];
  for (const item of value) {
    const id = peerIdOrNull(item);
    if (id && !ids.includes(id)) ids.push(id);
    if (ids.length >= RELAY_FAILED_MAX) break;
  }
  return ids;
}

/** Pares (live, pai): os que falharam e os que já entregam. */
function relayLinkPairs(value) {
  if (!Array.isArray(value)) return [];
  const pairs = [];
  const seen = new Set();
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const sharerId = peerIdOrNull(item.sharerId);
    const parentId = peerIdOrNull(item.parentId);
    if (!sharerId || !parentId) continue;
    const key = `${sharerId}|${parentId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    pairs.push({ sharerId, parentId });
    if (pairs.length >= RELAY_FAILED_MAX) break;
  }
  return pairs;
}

function peerIdOrNull(value) {
  if (typeof value !== 'string') return null;
  const id = value.trim();
  if (!id || id.length > PEER_ID_MAX) return null;
  return id;
}

function summarizeHop(item) {
  if (!item || typeof item !== 'object') return null;
  const peerId = peerIdOrNull(item.peerId);
  const parentId = peerIdOrNull(item.parentId);
  const rawHop = finite(item.hop);
  if (!peerId || !parentId || rawHop === null) return null;
  const hop = Math.max(1, Math.min(6, Math.floor(rawHop)));
  return { peerId, parentId, hop };
}

const RELAY_HOPS_MAX = 512;

export function summarizePlan(msg) {
  if (!msg || typeof msg !== 'object') return null;
  const primaryRelayId = peerIdOrNull(msg.primaryRelayId);
  const secondaryRelayId = peerIdOrNull(msg.secondaryRelayId);
  const rawStream = finite(msg.streamId);
  const streamId = rawStream === null ? 0 : Math.max(0, Math.min(0xffffffff, Math.floor(rawStream)));
  const hops = Array.isArray(msg.hops)
    ? msg.hops.slice(0, RELAY_HOPS_MAX).map(summarizeHop).filter(Boolean)
    : [];
  return {
    streamId,
    primaryRelayId,
    secondaryRelayId: secondaryRelayId && secondaryRelayId !== primaryRelayId ? secondaryRelayId : null,
    splitEvenOdd: msg.splitEvenOdd === true && !!primaryRelayId && !!secondaryRelayId,
    canLocalNodeRelay: msg.canLocalNodeRelay === true,
    hops,
  };
}

export function relayLinkRole(value) {
  if (value === 'sender' || value === 'receiver' || value === 'relay') return value;
  return null;
}

export function relayPurpose(value) {
  if (value === 'relay-fanout' || value === 'chat-file' || value === 'room-comms' || value === 'native-relay' || value === 'party-swarm') {
    return value;
  }
  return null;
}

/** `sharerId` curto repassado em offer/answer/ICE do relay nativo. */
export function relaySharerId(value) {
  return peerIdOrNull(value);
}
