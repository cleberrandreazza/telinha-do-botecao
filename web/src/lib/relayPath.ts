/**
 * Plano de relay e o pacote binário de 16 bytes.
 * O layout é o mesmo de `src-tauri/src/packet_buffer.rs`:
 * media, flags, seq u16, timestamp u32, frag idx, frag total, payload len u16, stream id u32.
 * Tudo em big-endian. O pacote inteiro cabe em 16_000 bytes.
 */

export const HEADER_BYTES = 16;
export const MAX_PACKET_BYTES = 16_000;
export const MAX_PAYLOAD_BYTES = MAX_PACKET_BYTES - HEADER_BYTES;
export const KEYFRAME_FLAG = 0x01;
export const RELAY_CHANNEL_LABEL = 'telinha-relay';
export const RELAY_CHANNEL_OPTIONS = { ordered: false, maxRetransmits: 0 };
const MIN_DIRECT_BITRATE_RATIO = 0.25;

/** A árvore de relay só liga em build com `VITE_RELAY_TREE=1`, como o da release. */
export function relayTreeEnabledByBuild(flag: string | undefined): boolean {
  return flag?.trim() === '1';
}

/** Sobe quando a árvore muda de um jeito que o app anterior não acompanha. */
export const RELAY_PROTOCOL = 2;

/** App antigo fecha o direto antes de o relay entregar, ou não volta a ele: recebe do host. */
export function canJoinRelayTree(desktop: boolean, protocol: number | undefined): boolean {
  return !desktop || (protocol ?? 0) >= RELAY_PROTOCOL;
}

const RELAY_SHARE_KEY = 'telinha-relay-share';

/** Repassar a live a outras pessoas gasta o upload de quem assiste, que pode desligar isso. */
export function relayShareEnabled(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): boolean {
  try {
    return storage?.getItem(RELAY_SHARE_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setRelayShareEnabled(enabled: boolean, storage: Pick<Storage, 'setItem'> = globalThis.localStorage): void {
  storage.setItem(RELAY_SHARE_KEY, enabled ? 'on' : 'off');
}

export interface RelayHopView {
  peerId: string;
  parentId: string;
  hop: number;
}

export interface RelayPlan {
  streamId?: number;
  primaryRelayId: string | null;
  secondaryRelayId: string | null;
  splitEvenOdd: boolean;
  canLocalNodeRelay: boolean;
  sharerId?: string | null;
  hops?: RelayHopView[];
  /** Vagas para navegador atrás de quem repassa. Só o app de quem transmite calcula. */
  webTreeSlots?: number;
}

export interface TopologyView {
  mode: 'direct' | 'ai-relay';
  text: string;
  relayNodeId: string | null;
}

export interface EncodedFrame {
  data: ArrayBuffer;
  type?: string;
  timestamp?: number;
}

export function directBitrateCeiling(
  baseBitrate: number,
  directConnections: number,
  measuredBitrate: number | null = null,
): number {
  if (!Number.isFinite(baseBitrate) || baseBitrate <= 0) return 0;
  const count = Number.isFinite(directConnections) ? Math.floor(directConnections) : 1;
  const base = Math.floor(baseBitrate);
  if (count <= 1) return base;
  const shared = Math.floor(baseBitrate / count);
  const floor = Math.floor(baseBitrate * MIN_DIRECT_BITRATE_RATIO);
  const divided = Math.max(shared, floor);
  if (measuredBitrate == null || !Number.isFinite(measuredBitrate) || measuredBitrate <= 0) return divided;
  // `measuredBitrate` é a estimativa da própria conexão, que já reflete a fatia dela
  // do uplink. Dividir de novo por `count` prendia o ABR em 960x540 com 3 espectadores.
  // O teto da resolução continua valendo.
  return Math.min(base, Math.max(divided, Math.floor(measuredBitrate)));
}

const UPLINK_CAP_MIN_DELTA = 0.2;
const UPLINK_CAP_MIN_INTERVAL_MS = 10_000;

/**
 * Um teto novo só entra se a diferença passar de 20% e já tiverem passado 10 s
 * desde a última aplicação. Sem teto anterior, aplica na hora.
 */
export function shouldRefreshUplinkCap(
  previous: number | undefined,
  next: number,
  elapsedMs: number | null,
): boolean {
  if (previous === undefined || !Number.isFinite(previous) || previous <= 0) return true;
  if (!Number.isFinite(next) || next < 0) return false;
  if (Math.abs(next - previous) / previous <= UPLINK_CAP_MIN_DELTA) return false;
  if (elapsedMs !== null && elapsedMs < UPLINK_CAP_MIN_INTERVAL_MS) return false;
  return true;
}

export function gamingModeForFrameRate(frameRate: number): boolean {
  return frameRate >= 60;
}

export function relayTargetIds(plan: RelayPlan | null): string[] {
  if (!plan?.primaryRelayId) return [];
  const ids = [plan.primaryRelayId];
  if (plan.splitEvenOdd && plan.secondaryRelayId) ids.push(plan.secondaryRelayId);
  return ids;
}

export function viewersForRelay(
  relayId: string,
  plan: RelayPlan,
  desktopIds: string[],
  sharerId: string,
): string[] {
  const secondary = plan.splitEvenOdd ? plan.secondaryRelayId : null;
  if (!plan.primaryRelayId) return [];
  if (relayId !== plan.primaryRelayId && relayId !== secondary) return [];
  const excluded = new Set<string>([relayId, plan.primaryRelayId, sharerId]);
  if (secondary) excluded.add(secondary);
  const viewers = desktopIds.filter((id) => id.length > 0 && !excluded.has(id));
  const mine = !secondary || relayId === plan.primaryRelayId
    ? viewers.filter((_, index) => !secondary || index % 2 === 0)
    : viewers.filter((_, index) => index % 2 === 1);
  return mine.slice(0, 2);
}

export function directSenderIds(senderIds: string[], plan: RelayPlan | null): string[] {
  const relays = new Set(relayTargetIds(plan));
  return senderIds.filter((id) => !relays.has(id));
}

/** Peers que o host nativo ainda alimenta diretamente (filhos imediatos na árvore). */
export function allowedDirectPeersFromHops(plan: RelayPlan | null, hostId: string): string[] {
  if (!plan?.hops?.length || !hostId) return [];
  return plan.hops.filter((hop) => hop.parentId === hostId).map((hop) => hop.peerId);
}

export interface AnnouncedRelayLoad {
  activeChildren: number;
  activeRelayedStreams: number;
}

/**
 * Carga anunciada pelo peer, vista por quem calcula o plano desta live.
 * Se o plano atual já põe filhos sob esse peer, um dos relays anunciados é
 * esta própria live: contá-lo como carga tirava a vaga do relay no plano
 * seguinte, ele largava, voltava a parecer livre e a árvore trocava a cada
 * 2 s — sem nenhuma conexão chegar a fechar.
 */
export function loadExcludingOwnRelay(
  announced: AnnouncedRelayLoad,
  peerId: string,
  plan: RelayPlan | null,
): AnnouncedRelayLoad {
  const relaysThisLive = (plan?.hops ?? []).some((hop) => hop.parentId === peerId);
  if (!relaysThisLive) return { ...announced };
  return {
    activeChildren: Math.max(0, announced.activeChildren - 1),
    activeRelayedStreams: Math.max(0, announced.activeRelayedStreams - 1),
  };
}

/**
 * Esta pessoa não pode repassar a live de `sharerId`: ela transmite a própria, ou o nó relay da
 * máquina dela (só há um) já atende outra. Os filhos esperariam 3 s por um vídeo que não vem.
 */
export function relayTakenElsewhere(
  announced: { isCurrentlyBroadcasting?: boolean; relayNodeSharerId?: string } | undefined,
  sharerId: string,
): boolean {
  return announced?.isCurrentlyBroadcasting === true
    || (!!announced?.relayNodeSharerId && announced.relayNodeSharerId !== sharerId);
}

/**
 * Carga que entra na eleição do relay. Sem medida anunciada o peer não é
 * candidato (CPU 100, upload 0): valor inventado elegia quem ainda não mediu.
 * O QA da fase 3b força valores bons para montar a árvore sempre.
 */
export function electionLoad(
  announced: { uploadKbps?: number; cpuPercent?: number; relayOptOut?: boolean } | undefined,
  qa: boolean,
): { uploadKbps: number; cpuPercent: number } {
  if (announced?.relayOptOut) return { uploadKbps: 0, cpuPercent: 100 };
  const upload = announced?.uploadKbps;
  const cpu = announced?.cpuPercent;
  if (qa) {
    return {
      uploadKbps: Math.max(upload ?? 0, 20_000),
      cpuPercent: Math.min(cpu != null && cpu > 0 ? cpu : 15, 20),
    };
  }
  return { uploadKbps: upload ?? 0, cpuPercent: cpu ?? 100 };
}

export interface MeasuredPath {
  rttMs: number;
  loss: number;
}

const UNMEASURED_PATH: MeasuredPath = { rttMs: 10, loss: 0 };

/**
 * Caminho host → espectador que entra na eleição. Quem está atrás de relay não tem
 * envio direto para medir: vale a última medida dele e, sem nenhuma, o pior caminho
 * medido na sala. Um valor otimista fixo fazia a folha parecer melhor que o relay em
 * uso e tomava o posto dele. `lastMeasured` guarda as medidas entre as chamadas.
 */
export function pathForElection(
  peerId: string,
  reports: readonly { peerId?: string | null; rttMs: number | null; loss: number | null }[],
  lastMeasured: Map<string, MeasuredPath>,
): MeasuredPath {
  for (const report of reports) {
    if (!report.peerId || report.rttMs == null) continue;
    lastMeasured.set(report.peerId, { rttMs: report.rttMs, loss: report.loss ?? 0 });
  }
  const own = lastMeasured.get(peerId);
  if (own) return own;
  let worst: MeasuredPath | null = null;
  for (const path of lastMeasured.values()) {
    if (!worst || path.rttMs > worst.rttMs) worst = path;
  }
  return worst ?? UNMEASURED_PATH;
}

/** O servidor não repassa `to`: sem ele, a mensagem que chegou já é desta máquina. */
export function relaySignalIsForMe(to: string | undefined, myPeerId: string): boolean {
  return to === undefined || to === myPeerId;
}

/** Identificador de um elo do relay: filho e pai. */
export function relayLinkId(peerId: string, parentId: string): string {
  return `${peerId}|${parentId}`;
}

/** Pares (filho, pai) que falharam na live de `sharerId`, segundo a telemetria de cada espectador. */
export function failedLinksForSharer(
  announcements: Iterable<[string, { relayFailedLinks: { sharerId: string; parentId: string }[] }]>,
  sharerId: string,
): Set<string> {
  const links = new Set<string>();
  for (const [peerId, announced] of announcements) {
    for (const link of announced.relayFailedLinks) {
      if (link.sharerId === sharerId) links.add(relayLinkId(peerId, link.parentId));
    }
  }
  return links;
}

/** Live cuja rota passa por `parentId` (troca em teste ou relay já na tela); null se não é pai de relay. */
export function sharerOfRelayParent(
  parentId: string,
  pending: ReadonlyMap<string, string>,
  active: ReadonlyMap<string, string>,
): string | null {
  for (const map of [active, pending]) {
    for (const [sharerId, parent] of map) {
      if (parent === parentId) return sharerId;
    }
  }
  return null;
}

/**
 * Plano B por par: quem anunciou que o relay daquele pai não entregou vídeo
 * passa a receber direto do host. Outros pares do mesmo filho continuam valendo.
 */
export function planWithDirectFallback(
  plan: RelayPlan,
  failedLinks: ReadonlySet<string>,
  hostId: string,
): RelayPlan {
  const hops = plan.hops ?? [];
  const failed = (hop: { peerId: string; parentId: string }) => hop.parentId !== hostId && failedLinks.has(relayLinkId(hop.peerId, hop.parentId));
  if (failedLinks.size === 0 || !hops.some(failed)) return plan;
  const nextHops = hops.map((hop) => (failed(hop) ? { peerId: hop.peerId, parentId: hostId, hop: 1 } : hop));
  const parents = new Set(nextHops.filter((hop) => hop.parentId !== hostId).map((hop) => hop.parentId));
  const stillRelay = (id: string | null) => (id && parents.has(id) ? id : null);
  const primaryRelayId = stillRelay(plan.primaryRelayId) ?? ([...parents][0] ?? null);
  const secondary = stillRelay(plan.secondaryRelayId);
  return {
    ...plan,
    primaryRelayId,
    secondaryRelayId: secondary && secondary !== primaryRelayId ? secondary : null,
    splitEvenOdd: false,
    hops: nextHops,
  };
}

export function hopForPeer(plan: RelayPlan | null, peerId: string) {
  return plan?.hops?.find((hop) => hop.peerId === peerId) ?? null;
}

export function topologyView(plan: RelayPlan | null, active: boolean): TopologyView {
  if (!active || !plan?.primaryRelayId) {
    return { mode: 'direct', text: 'Rota Direta P2P', relayNodeId: null };
  }
  const relayNodeId = plan.splitEvenOdd && plan.secondaryRelayId
    ? `${plan.primaryRelayId} / ${plan.secondaryRelayId}`
    : plan.primaryRelayId;
  return {
    mode: 'ai-relay',
    text: 'Via Nó Relay IA (Zero-Transcoding)',
    relayNodeId,
  };
}

export function fragmentPayload(
  mediaType: number,
  flags: number,
  seqNumber: number,
  timestamp: number,
  streamId: number,
  payload: Uint8Array,
): Uint8Array[] {
  const chunks: Uint8Array[] = [];
  if (payload.byteLength === 0) {
    chunks.push(new Uint8Array(0));
  } else {
    for (let offset = 0; offset < payload.byteLength; offset += MAX_PAYLOAD_BYTES) {
      chunks.push(payload.subarray(offset, Math.min(payload.byteLength, offset + MAX_PAYLOAD_BYTES)));
    }
  }
  if (chunks.length > 255) return [];
  return chunks.map((chunk, index) => encodePacket(
    mediaType,
    flags,
    seqNumber,
    timestamp,
    index,
    chunks.length,
    streamId,
    chunk,
  ));
}

export function encodePacket(
  mediaType: number,
  flags: number,
  seqNumber: number,
  timestamp: number,
  fragIdx: number,
  fragTotal: number,
  streamId: number,
  payload: Uint8Array,
): Uint8Array {
  const packet = new Uint8Array(HEADER_BYTES + payload.byteLength);
  const view = new DataView(packet.buffer);
  packet[0] = mediaType & 0xff;
  packet[1] = flags & 0xff;
  view.setUint16(2, seqNumber & 0xffff, false);
  view.setUint32(4, timestamp >>> 0, false);
  packet[8] = fragIdx & 0xff;
  packet[9] = fragTotal & 0xff;
  view.setUint16(10, payload.byteLength & 0xffff, false);
  view.setUint32(12, streamId >>> 0, false);
  packet.set(payload, HEADER_BYTES);
  return packet;
}

export interface ParsedPacket {
  mediaType: number;
  flags: number;
  seqNumber: number;
  timestamp: number;
  fragIdx: number;
  fragTotal: number;
  streamId: number;
  keyframe: boolean;
  payload: Uint8Array;
}

export function parsePacket(bytes: Uint8Array): ParsedPacket | null {
  if (bytes.byteLength < HEADER_BYTES || bytes.byteLength > MAX_PACKET_BYTES) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fragIdx = bytes[8];
  const fragTotal = bytes[9];
  const payloadLen = view.getUint16(10, false);
  if (fragTotal === 0 || fragIdx >= fragTotal) return null;
  if (payloadLen > MAX_PAYLOAD_BYTES) return null;
  if (bytes.byteLength !== HEADER_BYTES + payloadLen) return null;
  const flags = bytes[1];
  return {
    mediaType: bytes[0],
    flags,
    seqNumber: view.getUint16(2, false),
    timestamp: view.getUint32(4, false),
    fragIdx,
    fragTotal,
    streamId: view.getUint32(12, false),
    keyframe: (flags & KEYFRAME_FLAG) !== 0,
    payload: bytes.subarray(HEADER_BYTES),
  };
}

export function packetizeEncodedFrame(frame: EncodedFrame, seq: number, streamId: number): Uint8Array[] {
  const flags = frame.type === 'key' ? KEYFRAME_FLAG : 0;
  const timestamp = Math.floor((frame.timestamp ?? 0) / 1000) >>> 0;
  return fragmentPayload(1, flags, seq & 0xffff, timestamp, streamId >>> 0, new Uint8Array(frame.data));
}

type EncodedStreams = {
  readable: ReadableStream<EncodedFrame>;
  writable: WritableStream<EncodedFrame>;
};

type EncodedSender = {
  createEncodedStreams?: () => EncodedStreams;
};

export function supportsEncodedStreams(sender: object): boolean {
  return typeof (sender as EncodedSender).createEncodedStreams === 'function';
}

/**
 * Lê o frame já codificado. `writeBack` devolve o mesmo frame ao RTP,
 * então o relay continua assistindo pelo vídeo normal se o datachannel cair.
 * Sem `createEncodedStreams`, devolve null e o WebRTC direto segue intacto.
 */
export function startEncodedPump(
  sender: object,
  onFrame: (frame: EncodedFrame) => void,
  writeBack: boolean,
): { stop: () => void } | null {
  const createEncodedStreams = (sender as EncodedSender).createEncodedStreams;
  if (typeof createEncodedStreams !== 'function') return null;
  let streams: EncodedStreams;
  try {
    streams = createEncodedStreams.call(sender);
  } catch {
    return null;
  }
  const reader = streams.readable.getReader();
  const writer = writeBack ? streams.writable.getWriter() : null;
  let stopped = false;
  void (async () => {
    try {
      while (!stopped) {
        const next = await reader.read();
        if (next.done || !next.value) break;
        onFrame(next.value);
        if (writer) await writer.write(next.value);
      }
    } catch {
      // Sender fechado: a conexão direta continua no caminho de sempre.
    } finally {
      try { reader.releaseLock(); } catch { /* já solto */ }
      if (writer) {
        try { await writer.close(); } catch { /* já fechado */ }
      }
    }
  })();
  return { stop: () => { stopped = true; } };
}

export function canPlayEncodedLocally(): boolean {
  const scope = globalThis as typeof globalThis & {
    VideoDecoder?: unknown;
    MediaStreamTrackGenerator?: unknown;
  };
  return typeof scope.VideoDecoder === 'function' && typeof scope.MediaStreamTrackGenerator === 'function';
}
