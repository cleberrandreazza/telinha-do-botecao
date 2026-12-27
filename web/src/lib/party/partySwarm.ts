import type { SignalingClient } from '../signaling';
import type { ServerMessage } from '../types';
import { directIceServers, peerRtcConfiguration, uniqueIceCandidates } from '../icePolicy';
import type { PartySource } from './partyTypes';
import { archiveDiagnosticReport } from '../diagnostics/export';
import { isDiagnosticsRecording, onDiagnosticsRecordingChange } from '../diagnostics/recording';
import { Bitfield, pickPiece, pieceCount, pieceLength } from './pieceMap';
import { FilePieceStore, openDownloadStore, type PieceStore } from './pieceStore';
import { manifestDigest, sha256Hex, type PartyManifest } from './manifest';
import {
  PARTY_MANIFEST_BATCH,
  PARTY_SUBCHUNK_BYTES,
  PARTY_SWARM_CHANNEL,
  decodeChunk,
  encodeChunk,
  encodeControl,
  parseControl,
  shouldInitiate,
  type SwarmControl,
} from './swarmProtocol';

type FileSource = Extract<PartySource, { kind: 'file' }>;

/** Pedidos em andamento por par. Pouco o bastante para não afogar um upload doméstico. */
const MAX_INFLIGHT_PER_LINK = 4;
/** Pares com quem este cliente abre conexão (os que abrem para ele não contam). */
const MAX_OUTGOING_LINKS = 8;
const INFLIGHT_TIMEOUT_MS = 20_000;
const MANIFEST_RETRY_MS = 3_000;
const MAX_STRIKES = 3;
const SEND_BUFFER_LIMIT = 1_000_000;

export interface SwarmCallbacks {
  onProgress(update: { progress: number; links: number; uploadedPieces: number }): void;
  onComplete(blob: Blob): void;
  onError(message: string): void;
}

interface ManifestAcc {
  total: number;
  hashes: string[];
}

interface Link {
  peerId: string;
  linkId: string;
  createdAt: number;
  connectedAt: number | null;
  collectionStartedAt: number;
  lastArchiveAt: number;
  lastStatsAt: number;
  bytesSent: number;
  bytesReceived: number;
  piecesSent: number;
  piecesReceived: number;
  timedOutPieces: number;
  integrityFailures: number;
  network: { rttMs: number | null; localCandidateType: string | null; remoteCandidateType: string | null; protocol: string | null };
  pc: RTCPeerConnection;
  channel: RTCDataChannel | null;
  remote: Bitfield;
  inflight: Set<number>;
  inflightAt: Map<number, number>;
  rx: Map<number, { buffer: Uint8Array; got: number }>;
  sentBits: boolean;
  strikes: number;
  serveChain: Promise<void>;
  iceEarly: RTCIceCandidateInit[];
  manifestAcc: ManifestAcc | null;
}

interface Session {
  partyId: string;
  source: FileSource;
  count: number;
  hashes: string[] | null;
  local: Bitfield;
  store: PieceStore | null;
  availability: Uint16Array;
  inflightAll: Set<number>;
  complete: boolean;
  uploaded: number;
  cb: SwarmCallbacks;
  scheduleQueued: boolean;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Distribuição P2P do arquivo da watch party entre quem está na sala.
 * Cada baixador abre canais de dados com alguns pares, pede primeiro os
 * pedaços mais raros e confere o SHA-256 de cada um contra o manifesto.
 * Quem termina continua servindo, então o upload do anfitrião não cresce
 * com o tamanho da sala.
 */
export class PartySwarm {
  private readonly signal: SignalingClient;
  private readonly myPeerId: () => string;
  private session: Session | null = null;
  private readonly links = new Map<string, Link>();
  private participants: string[] = [];
  private rtcConfig: RTCConfiguration | null = null;
  private unsub: (() => void) | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastRetry = 0;
  private readonly stopRecordingListener: () => void;

  constructor(signal: SignalingClient, myPeerId: () => string) {
    this.signal = signal;
    this.myPeerId = myPeerId;
    this.unsub = signal.onMessage((msg) => void this.onSignal(msg));
    this.stopRecordingListener = onDiagnosticsRecordingChange((enabled) => this.onDiagnosticsRecordingChange(enabled));
  }

  get linkCount(): number {
    let open = 0;
    for (const link of this.links.values()) if (link.channel?.readyState === 'open') open += 1;
    return open;
  }

  /** Anfitrião: o arquivo e o manifesto já estão prontos, todos os pedaços são dele. */
  seed(partyId: string, source: FileSource, file: Blob, manifest: PartyManifest, cb: SwarmCallbacks) {
    this.stop();
    const count = pieceCount(source.size, source.pieceSize);
    const local = new Bitfield(count);
    for (let i = 0; i < count; i += 1) local.set(i);
    this.session = {
      partyId,
      source,
      count,
      hashes: manifest.hashes,
      local,
      store: new FilePieceStore(file, source.pieceSize),
      availability: new Uint16Array(count),
      inflightAll: new Set(),
      complete: true,
      uploaded: 0,
      cb,
      scheduleQueued: false,
    };
    this.startTimer();
    this.syncLinks();
  }

  /** Espectador: baixa de quem tiver o arquivo. */
  async leech(partyId: string, source: FileSource, cb: SwarmCallbacks) {
    this.stop();
    const count = pieceCount(source.size, source.pieceSize);
    const session: Session = {
      partyId,
      source,
      count,
      hashes: null,
      local: new Bitfield(count),
      store: null,
      availability: new Uint16Array(count),
      inflightAll: new Set(),
      complete: false,
      uploaded: 0,
      cb,
      scheduleQueued: false,
    };
    this.session = session;
    this.startTimer();
    session.store = await openDownloadStore(partyId);
    if (this.session !== session) {
      await session.store.dispose();
      return;
    }
    this.syncLinks();
  }

  setParticipants(ids: string[]) {
    this.participants = ids;
    this.syncLinks();
  }

  stop() {
    const session = this.session;
    this.session = null;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    // Preserva os relatórios antes de fechar os canais. O session=null evita que
    // dropLink agende novas requisições enquanto a sessão está sendo encerrada.
    if (session && isDiagnosticsRecording()) {
      for (const link of this.links.values()) {
        void archiveDiagnosticReport(this.diagnosticReport(session, link, 'party-stopped'), 'party-stopped', `active-party:${link.linkId}:${link.collectionStartedAt}`);
      }
    }
    for (const link of [...this.links.values()]) this.dropLink(link.peerId, 'party-stopped');
    void session?.store?.dispose();
  }

  destroy() {
    this.stop();
    this.unsub?.();
    this.unsub = null;
    this.stopRecordingListener();
  }

  /**
   * Persiste os contadores de cada link antes de zerá-los para a próxima janela.
   * Assim, cancelar o ZIP ou falhar ao salvá-lo não descarta bytes/pieces acumulados.
   */
  async checkpointDiagnosticsForExport(): Promise<void> {
    const session = this.session;
    if (!session || !isDiagnosticsRecording()) return;
    for (const link of this.links.values()) {
      const archiveId = `active-party:${link.linkId}:${link.collectionStartedAt}`;
      const report = this.diagnosticReport(session, link, 'checkpoint');
      const savedId = await archiveDiagnosticReport(report, 'checkpoint', archiveId);
      if (!savedId) {
        throw new Error('Não foi possível guardar os registros da Watch Party no armazenamento local. Nenhum registro foi descartado.');
      }
      this.resetLinkCounters(link);
    }
  }

  private onDiagnosticsRecordingChange(enabled: boolean) {
    const session = this.session;
    if (!session) return;
    for (const link of this.links.values()) {
      if (!enabled) void archiveDiagnosticReport(this.diagnosticReport(session, link, 'coleta-desativada'), 'coleta-desativada', `active-party:${link.linkId}:${link.collectionStartedAt}`);
      this.resetLinkCounters(link);
    }
  }

  private resetLinkCounters(link: Link) {
    link.collectionStartedAt = Date.now();
    link.lastArchiveAt = link.collectionStartedAt;
    link.lastStatsAt = 0;
    link.bytesSent = 0;
    link.bytesReceived = 0;
    link.piecesSent = 0;
    link.piecesReceived = 0;
    link.timedOutPieces = 0;
    link.integrityFailures = 0;
    link.network = { rttMs: null, localCandidateType: null, remoteCandidateType: null, protocol: null };
  }

  private diagnosticReport(session: Session, link: Link, reason: string): Record<string, unknown> {
    const endedAt = Date.now();
    return {
      schemaVersion: 1,
      kind: 'watch-party-swarm',
      partyId: session.partyId,
      playbackId: session.source.manifestHash,
      linkId: link.linkId,
      role: 'peer',
      sourceKind: 'file',
      hasCompleteFile: session.local.complete,
      connectionCreatedAt: link.createdAt,
      firstConnectedAt: link.connectedAt,
      collectedFrom: link.collectionStartedAt,
      collectedTo: endedAt,
      collectionDurationMs: Math.max(0, endedAt - link.collectionStartedAt),
      closeReason: reason,
      connectionState: link.pc.connectionState,
      iceConnectionState: link.pc.iceConnectionState,
      channelState: link.channel?.readyState ?? 'none',
      bytesSent: link.bytesSent,
      bytesReceived: link.bytesReceived,
      piecesSent: link.piecesSent,
      piecesReceived: link.piecesReceived,
      timedOutPieces: link.timedOutPieces,
      integrityFailures: link.integrityFailures,
      inFlightPieces: link.inflight.size,
      network: link.network,
      limitations: [
        'Métricas de transferência P2P da Watch Party; não representam o tráfego HTTP/YouTube do player.',
        'Cada ponta registra seus próprios bytes enviados e recebidos. linkId e partyId permitem cruzar os arquivos.',
      ],
    };
  }

  private async sampleLinkNetwork(link: Link) {
    try {
      const stats = await link.pc.getStats();
      if (this.links.get(link.peerId) !== link) return;
      let pair: RTCStats | undefined;
      stats.forEach((report) => {
        const item = report as RTCStats & { selected?: boolean; nominated?: boolean; state?: string };
        if (item.type === 'candidate-pair' && (item.selected || (item.nominated && item.state === 'succeeded'))) pair = report;
      });
      const selected = pair as (RTCStats & { currentRoundTripTime?: number; localCandidateId?: string; remoteCandidateId?: string }) | undefined;
      if (!selected) return;
      // RTCIceCandidateStats não está no lib DOM desta versão do TypeScript: só os campos usados.
      type CandidateStats = RTCStats & { candidateType?: string; protocol?: string };
      const local = stats.get(selected.localCandidateId ?? '') as CandidateStats | undefined;
      const remote = stats.get(selected.remoteCandidateId ?? '') as CandidateStats | undefined;
      link.network = {
        rttMs: typeof selected.currentRoundTripTime === 'number' ? selected.currentRoundTripTime * 1000 : null,
        localCandidateType: local?.candidateType ?? null,
        remoteCandidateType: remote?.candidateType ?? null,
        protocol: local?.protocol ?? remote?.protocol ?? null,
      };
    } catch {
      // Algumas implementações não expõem getStats() no RTCPeerConnection.
    }
  }

  // ── Ligações ───────────────────────────────────────────

  private startTimer() {
    if (this.timer) clearInterval(this.timer);
    this.timer = setInterval(() => this.tick(), 1_000);
  }

  private tick() {
    const session = this.session;
    if (!session) return;
    const now = Date.now();
    for (const link of this.links.values()) {
      for (const [index, at] of [...link.inflightAt]) {
        if (now - at < INFLIGHT_TIMEOUT_MS) continue;
        this.release(session, link, index);
        if (isDiagnosticsRecording()) link.timedOutPieces += 1;
        link.strikes += 1;
      }
      if (link.strikes >= MAX_STRIKES) this.dropLink(link.peerId, 'too-many-strikes');
      if (isDiagnosticsRecording() && now - link.lastStatsAt >= 5_000) {
        link.lastStatsAt = now;
        void this.sampleLinkNetwork(link);
      }
      if (isDiagnosticsRecording() && now - link.lastArchiveAt >= 60_000) {
        link.lastArchiveAt = now;
        void archiveDiagnosticReport(
          this.diagnosticReport(session, link, 'checkpoint'),
          'checkpoint',
          `active-party:${link.linkId}:${link.collectionStartedAt}`,
        );
      }
    }
    if (!session.hashes && now - this.lastRetry >= MANIFEST_RETRY_MS) {
      this.lastRetry = now;
      for (const link of this.links.values()) this.sendControl(link, { t: 'manifest-req' });
    }
    // Conexão derrubada volta sozinha, sem depender de alguém mexer na sala.
    this.syncLinks();
    this.schedule();
  }

  private syncLinks() {
    const session = this.session;
    if (!session) return;
    const me = this.myPeerId();
    const wanted = new Set(this.participants.filter((id) => id && id !== me));
    for (const peerId of [...this.links.keys()]) {
      if (!wanted.has(peerId)) this.dropLink(peerId);
    }
    let outgoing = 0;
    for (const peerId of wanted) {
      if (this.links.has(peerId)) {
        if (shouldInitiate(me, peerId)) outgoing += 1;
        continue;
      }
      if (!shouldInitiate(me, peerId) || outgoing >= MAX_OUTGOING_LINKS) continue;
      outgoing += 1;
      void this.connect(peerId).catch(() => this.dropLink(peerId));
    }
    this.emitProgress();
  }

  private async iceConfig(): Promise<RTCConfiguration> {
    if (this.rtcConfig) return this.rtcConfig;
    // Enxame da festa não usa o TURN: a cota é pequena e fica para a tela e o áudio.
    this.rtcConfig = peerRtcConfiguration(directIceServers());
    return this.rtcConfig;
  }

  private newLink(peerId: string, pc: RTCPeerConnection, linkId: string): Link {
    const session = this.session;
    const link: Link = {
      peerId,
      linkId,
      createdAt: Date.now(),
      connectedAt: null,
      collectionStartedAt: Date.now(),
      lastArchiveAt: Date.now(),
      lastStatsAt: 0,
      bytesSent: 0,
      bytesReceived: 0,
      piecesSent: 0,
      piecesReceived: 0,
      timedOutPieces: 0,
      integrityFailures: 0,
      network: { rttMs: null, localCandidateType: null, remoteCandidateType: null, protocol: null },
      pc,
      channel: null,
      remote: new Bitfield(session?.count ?? 0),
      inflight: new Set(),
      inflightAt: new Map(),
      rx: new Map(),
      sentBits: false,
      strikes: 0,
      serveChain: Promise.resolve(),
      iceEarly: [],
      manifestAcc: null,
    };
    pc.onicecandidate = (event) => {
      if (!event.candidate) return;
      this.signal.send({
        type: 'ice-candidate',
        to: peerId,
        candidate: event.candidate.toJSON(),
        purpose: 'party-swarm',
        linkId: link.linkId,
      });
    };
    pc.ondatachannel = (event) => {
      if (event.channel.label === PARTY_SWARM_CHANNEL) this.bind(link, event.channel);
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        if (this.links.get(peerId) === link) this.dropLink(peerId);
      }
    };
    this.links.set(peerId, link);
    return link;
  }

  private async connect(peerId: string) {
    const ice = await this.iceConfig();
    if (!this.session || this.links.has(peerId)) return;
    const pc = new RTCPeerConnection(ice);
    const linkId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `party-link-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const link = this.newLink(peerId, pc, linkId);
    this.bind(link, pc.createDataChannel(PARTY_SWARM_CHANNEL, { ordered: true }));
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    if (pc.localDescription && this.links.get(peerId) === link) {
      this.signal.send({ type: 'offer', to: peerId, sdp: pc.localDescription, purpose: 'party-swarm', linkId });
    }
  }

  private async onSignal(msg: ServerMessage) {
    if (msg.type !== 'offer' && msg.type !== 'answer' && msg.type !== 'ice-candidate') return;
    if (msg.purpose !== 'party-swarm' || !this.session) return;
    const from = msg.from;
    try {
      if (msg.type === 'offer') {
        this.dropLink(from);
        const pc = new RTCPeerConnection(await this.iceConfig());
        const linkId = msg.linkId || `party-link-legacy-${Date.now().toString(36)}`;
        const link = this.newLink(from, pc, linkId);
        await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
        await this.flushIce(link);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        if (pc.localDescription) {
          this.signal.send({ type: 'answer', to: from, sdp: pc.localDescription, purpose: 'party-swarm', linkId });
        }
      } else if (msg.type === 'answer') {
        const link = this.links.get(from);
        if (!link || (msg.linkId && msg.linkId !== link.linkId)) return;
        await link.pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
        await this.flushIce(link);
      } else {
        const link = this.links.get(from);
        if (!link || (msg.linkId && msg.linkId !== link.linkId)) return;
        if (!link.pc.remoteDescription) link.iceEarly.push(msg.candidate);
        else await link.pc.addIceCandidate(new RTCIceCandidate(msg.candidate)).catch(() => undefined);
      }
    } catch {
      this.dropLink(from);
    }
  }

  private async flushIce(link: Link) {
    const queued = uniqueIceCandidates(link.iceEarly);
    link.iceEarly = [];
    for (const candidate of queued) {
      await link.pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => undefined);
    }
  }

  private dropLink(peerId: string, reason = 'peer-left') {
    const link = this.links.get(peerId);
    if (!link) return;
    this.links.delete(peerId);
    const session = this.session;
    if (session) {
      if (isDiagnosticsRecording()) void archiveDiagnosticReport(this.diagnosticReport(session, link, reason), reason, `active-party:${link.linkId}:${link.collectionStartedAt}`);
      for (const index of link.inflight) session.inflightAll.delete(index);
      for (let i = 0; i < session.count; i += 1) {
        if (link.remote.has(i) && session.availability[i] > 0) session.availability[i] -= 1;
      }
    }
    link.channel?.close();
    link.pc.onconnectionstatechange = null;
    link.pc.close();
    this.emitProgress();
    this.schedule();
  }

  private bind(link: Link, channel: RTCDataChannel) {
    channel.binaryType = 'arraybuffer';
    link.channel = channel;
    channel.onopen = () => this.onOpen(link);
    channel.onclose = () => {
      if (this.links.get(link.peerId) === link) this.dropLink(link.peerId);
    };
    channel.onmessage = (event) => this.onMessage(link, event);
    if (channel.readyState === 'open') this.onOpen(link);
  }

  private onOpen(link: Link) {
    const session = this.session;
    if (!session) return;
    if (link.connectedAt === null) link.connectedAt = Date.now();
    if (session.hashes) this.sendBitfield(link);
    else this.sendControl(link, { t: 'manifest-req' });
    this.emitProgress();
  }

  // ── Mensagens ──────────────────────────────────────────

  private sendControl(link: Link, message: SwarmControl) {
    if (link.channel?.readyState !== 'open') return;
    try {
      link.channel.send(encodeControl(message));
    } catch {
      // canal fechando: o onclose limpa
    }
  }

  private sendBitfield(link: Link) {
    const session = this.session;
    if (!session) return;
    link.sentBits = true;
    this.sendControl(link, { t: 'bitfield', bits: session.local.toBase64() });
  }

  private onMessage(link: Link, event: MessageEvent) {
    if (typeof event.data === 'string') {
      const message = parseControl(event.data);
      if (message) void this.onControl(link, message);
      return;
    }
    if (event.data instanceof ArrayBuffer) {
      if (isDiagnosticsRecording()) link.bytesReceived += event.data.byteLength;
      const chunk = decodeChunk(event.data);
      if (chunk) void this.onChunk(link, chunk.index, chunk.offset, chunk.payload);
    }
  }

  private async onControl(link: Link, message: SwarmControl) {
    const session = this.session;
    if (!session) return;
    switch (message.t) {
      case 'manifest-req':
        this.sendManifest(link);
        break;
      case 'manifest':
        await this.onManifest(session, link, message);
        break;
      case 'bitfield': {
        const next = Bitfield.fromBase64(message.bits, session.count);
        if (!next) return;
        for (let i = 0; i < session.count; i += 1) {
          const had = link.remote.has(i);
          const has = next.has(i);
          if (has && !had) session.availability[i] += 1;
          else if (!has && had && session.availability[i] > 0) session.availability[i] -= 1;
        }
        link.remote = next;
        if (!link.sentBits && session.hashes) this.sendBitfield(link);
        this.schedule();
        break;
      }
      case 'have':
        if (message.i < session.count && !link.remote.has(message.i)) {
          link.remote.set(message.i);
          session.availability[message.i] += 1;
          this.schedule();
        }
        break;
      case 'nope':
        if (message.i < session.count && link.remote.has(message.i)) {
          link.remote.clear(message.i);
          if (session.availability[message.i] > 0) session.availability[message.i] -= 1;
        }
        this.release(session, link, message.i);
        this.schedule();
        break;
      case 'want':
        this.serve(session, link, message.i);
        break;
    }
  }

  private sendManifest(link: Link) {
    const session = this.session;
    if (!session?.hashes) return;
    const { source, hashes } = session;
    for (let from = 0; from < hashes.length; from += PARTY_MANIFEST_BATCH) {
      this.sendControl(link, {
        t: 'manifest',
        size: source.size,
        pieceSize: source.pieceSize,
        total: hashes.length,
        from,
        hashes: hashes.slice(from, from + PARTY_MANIFEST_BATCH),
      });
    }
    this.sendBitfield(link);
  }

  private async onManifest(
    session: Session,
    link: Link,
    message: Extract<SwarmControl, { t: 'manifest' }>,
  ) {
    if (session.hashes) return;
    const { source } = session;
    if (message.size !== source.size || message.pieceSize !== source.pieceSize || message.total !== session.count) {
      link.strikes = MAX_STRIKES;
      return;
    }
    if (message.from === 0) link.manifestAcc = { total: message.total, hashes: [] };
    const acc = link.manifestAcc;
    if (!acc || message.from !== acc.hashes.length) return;
    acc.hashes.push(...message.hashes);
    if (acc.hashes.length < acc.total) return;
    link.manifestAcc = null;
    const digest = await manifestDigest({ size: source.size, pieceSize: source.pieceSize, hashes: acc.hashes });
    if (session.hashes || this.session !== session) return;
    if (digest !== source.manifestHash) {
      link.strikes = MAX_STRIKES;
      this.dropLink(link.peerId);
      return;
    }
    session.hashes = acc.hashes;
    for (const other of this.links.values()) this.sendBitfield(other);
    this.schedule();
  }

  // ── Download ───────────────────────────────────────────

  private schedule() {
    const session = this.session;
    if (!session || session.scheduleQueued) return;
    session.scheduleQueued = true;
    queueMicrotask(() => {
      session.scheduleQueued = false;
      if (this.session === session) this.requestPieces(session);
    });
  }

  private requestPieces(session: Session) {
    if (!session.hashes || session.complete) return;
    for (const link of this.links.values()) {
      if (link.channel?.readyState !== 'open') continue;
      while (link.inflight.size < MAX_INFLIGHT_PER_LINK) {
        const start = Math.floor(Math.random() * session.count);
        const index = pickPiece(session.local, link.remote, session.inflightAll, session.availability, start);
        if (index === null) break;
        link.inflight.add(index);
        link.inflightAt.set(index, Date.now());
        session.inflightAll.add(index);
        this.sendControl(link, { t: 'want', i: index });
      }
    }
  }

  private release(session: Session, link: Link, index: number) {
    link.inflight.delete(index);
    link.inflightAt.delete(index);
    link.rx.delete(index);
    session.inflightAll.delete(index);
  }

  private async onChunk(link: Link, index: number, offset: number, payload: Uint8Array) {
    const session = this.session;
    if (!session?.hashes || !link.inflight.has(index)) return;
    // Chegou dado: a conexão está viva. O limite vale para silêncio, não para upload lento.
    const now = Date.now();
    for (const pending of link.inflightAt.keys()) link.inflightAt.set(pending, now);
    const length = pieceLength(session.source.size, session.source.pieceSize, index);
    if (offset + payload.byteLength > length) {
      if (isDiagnosticsRecording()) link.integrityFailures += 1;
      link.strikes += 1;
      this.release(session, link, index);
      return;
    }
    let rx = link.rx.get(index);
    if (!rx) {
      rx = { buffer: new Uint8Array(length), got: 0 };
      link.rx.set(index, rx);
    }
    rx.buffer.set(payload, offset);
    rx.got += payload.byteLength;
    if (rx.got < length) return;
    link.rx.delete(index);
    const digest = await sha256Hex(rx.buffer);
    if (this.session !== session) return;
    this.release(session, link, index);
    if (digest !== session.hashes?.[index]) {
      if (isDiagnosticsRecording()) link.integrityFailures += 1;
      link.strikes += 1;
      if (link.strikes >= MAX_STRIKES) this.dropLink(link.peerId);
      this.schedule();
      return;
    }
    if (session.local.has(index)) return;
    await session.store?.put(index, new Blob([rx.buffer as BlobPart]));
    if (this.session !== session) return;
    session.local.set(index);
    if (isDiagnosticsRecording()) link.piecesReceived += 1;
    for (const other of this.links.values()) this.sendControl(other, { t: 'have', i: index });
    this.emitProgress();
    if (session.local.complete) await this.finish(session);
    else this.schedule();
  }

  private async finish(session: Session) {
    if (session.complete || !session.store) return;
    session.complete = true;
    try {
      const blob = await session.store.assemble(session.count, session.source.mimeType);
      if (this.session === session) session.cb.onComplete(blob);
    } catch (error) {
      session.cb.onError(error instanceof Error ? error.message : 'falha ao montar o arquivo');
    }
  }

  // ── Upload ─────────────────────────────────────────────

  private serve(session: Session, link: Link, index: number) {
    link.serveChain = link.serveChain.then(async () => {
      const channel = link.channel;
      if (!channel || channel.readyState !== 'open') return;
      const blob = session.local.has(index) ? await session.store?.get(index) : null;
      if (!blob) {
        this.sendControl(link, { t: 'nope', i: index });
        return;
      }
      const bytes = new Uint8Array(await blob.arrayBuffer());
      for (let offset = 0; offset < bytes.byteLength; offset += PARTY_SUBCHUNK_BYTES) {
        while (channel.readyState === 'open' && channel.bufferedAmount > SEND_BUFFER_LIMIT) await sleep(10);
        if (channel.readyState !== 'open') return;
        const chunk = bytes.subarray(offset, offset + PARTY_SUBCHUNK_BYTES);
        const packet = encodeChunk(index, offset, chunk);
        channel.send(packet);
        if (isDiagnosticsRecording()) link.bytesSent += packet.byteLength;
      }
      session.uploaded += 1;
      if (isDiagnosticsRecording()) link.piecesSent += 1;
      this.emitProgress();
    }).catch(() => undefined);
  }

  private emitProgress() {
    const session = this.session;
    if (!session) return;
    session.cb.onProgress({
      progress: Math.floor((session.local.size / Math.max(1, session.count)) * 100),
      links: this.linkCount,
      uploadedPieces: session.uploaded,
    });
  }
}
