import { offerWithDecodableH264, videoAnswerRecvonly } from './h264Offer';
import {
  ensureIceServers,
  iceServersFromEnv,
  peerRtcConfiguration,
  readTurnEnv,
  shouldHoldIceCandidate,
  uniqueIceCandidates,
} from './icePolicy';
import { P2P_ROUTE_BLOCKED_MESSAGE, RECEIVER_PATH_STALL_MS } from './receiverIceStall';
import { createWatchReporter, probeFromStats, type WatchProbe } from './watchReport';
import type { StatsReportLike } from './diagnostics/types';
import { initialMediaWatch, stepMediaWatch, type MediaWatchState } from './receiverMediaWatchdog';
import { getDisplayMediaWithSystemAudio, hasSystemAudio } from './linuxSystemAudio';
import { isDiagnosticsRecording, onDiagnosticsRecordingChange } from './diagnostics/recording';
import { playerStreamChoice, receiverTrackCanPlay, receiverTrackShouldBind } from './receiverStream';
import { logSinal, readSinal, stampSinal } from './sinalTrace';
import { SignalingClient } from './signaling';
import {
  hasValidFrames,
  openRelayWatch,
  RELAY_RESCUE_MS,
  relayStartLimit,
  RelayCooldowns,
  relayIsSilent,
  relayNodeParent,
  relayReadyThrough,
  relaySignalTarget,
  stepRelayWatch,
  viewerHoldsVideo,
  type RelayWatch,
} from './relayWatch';
import { isNativeStreamDesktop } from './utils';
import { liveMpvEnabled } from './liveMpv';
import { applyLiveMpvStats } from './liveMpvStats';
import {
  RELAY_CHANNEL_LABEL,
  RELAY_CHANNEL_OPTIONS,
  directBitrateCeiling,
  shouldRefreshUplinkCap,
  allowedDirectPeersFromHops,
  loadExcludingOwnRelay,
  relayTakenElsewhere,
  planWithDirectFallback,
  failedLinksForSharer,
  sharerOfRelayParent,
  relayLinkId,
  canJoinRelayTree,
  RELAY_PROTOCOL,
  relayShareEnabled,
  relayTreeEnabledByBuild,
  electionLoad,
  pathForElection,
  relaySignalIsForMe,
  directSenderIds,
  hopForPeer,
  gamingModeForFrameRate,
  packetizeEncodedFrame,
  relayTargetIds,
  startEncodedPump,
  supportsEncodedStreams,
  viewersForRelay,
  type EncodedFrame,
  type MeasuredPath,
  type RelayPlan,
} from './relayPath';
import { setRelayTopology } from './relayStatus';
import { configureAudioSenderParameters, configureOpusReceiverSdp, configureOpusSenderSdp } from './opus';
import { assertScreenShareSupported, captureFrameRateConstraints, captureVideoConstraints, contentHintForSurface, orderVideoCodecs } from './screenShare';
import { asLinkRole, linkKey, oppositeRole, parseLinkKey, type LinkRole } from './links';
import {
  PREVIEW_INITIAL_DELAY_MS,
  startLocalStreamPreview,
  streamPreviewCaptureNeeded,
  type StreamPreviewControls,
} from './streamPreview';
import { audioSendersOf, reserveAudioSender } from './audioSenders';
import { describeSwitchError, errorNameOf, replaceTrackOnSenders, type DisplaySource, type TrackSenderLike } from './sourceSwitch';
import { nativeHostIsBroadcasting } from './nativeSharePath';
import { resolutionScaleDownBy, scalesWithCanvas, SurfaceFramePump } from './windowUpscale';
import type { PeerTelemetryReport, ServerMessage, StreamInfo } from './types';
import {
  AdaptiveBitrateController,
  senderMinBitrate,
  ConnectionMonitor,
  audioModeFromConfig,
  captureUnavailableMessage,
  commitPreparedShare,
  disabledAudioMessage,
  decideAudioScope,
  negotiationFromSdp,
  inspectAudioSdp,
  readAudioCapture,
  readCaptureProbe,
  readDisplaySurface,
  readEncoderEncoding,
  buildHostEnvelope,
  retainClosedSender,
  reportFilename,
  requestDisplayMedia,
  stripDisallowedAudio,
  triggerJsonDownload,
  SessionTimeline,
  type AudioLinkContext,
  type ShareMode,
  type AudioMode,
  type AudioPlaybackReport,
  type DiagnosticsSnapshot,
  type CaptureProbe,
  type ClosedSenderConnection,
  type EncoderProbe,
  type SenderCloseReason,
  type PeerConnectionLike,
  type PlaybackSample,
  type PreparedShare,
  type ScopeStream,
} from './diagnostics/index';
import { archiveDiagnosticReport, type DiagnosticReport, type NativeStreamReport } from './diagnostics/export';
import { ChatFileBridge } from './chatFileBridge';
import { RoomCommsManager, type RoomCommsSnapshot } from './roomComms';
import type { ChatFileAttachmentMeta } from './chatFileProtocol';

/** Com banda, resolução nativa e 30 FPS ficam. Sem banda, o encoder equilibra os dois. */
const VIDEO_DEGRADATION_PREFERENCE = 'balanced';

/** Relay legado no navegador (encoded streams). Mantido desligado na fase 3b nativa. */
const EXPERIMENTAL_RELAY_ENABLED = false;
/** Relay nativo str0m no desktop, ou no cliente marcado para o QA da fase 3b. */
function nativeRelayEnabled(): boolean {
  if (isNativeStreamDesktop()) return true;
  return relayQaMode();
}

/**
 * Árvore de relay publicada por quem transmite para espectadores reais.
 * O release a liga com `VITE_RELAY_TREE=1`; sem a chave, o build não a publica. O elo
 * amigo → amigo usa só STUN e pode não fechar entre certas redes: quem assiste guarda o
 * direto até o relay entregar vídeo e volta a ele quando o elo falha.
 */
const RELAY_TREE_FOR_USERS = relayTreeEnabledByBuild(import.meta.env.VITE_RELAY_TREE);

/** O servidor precisa autorizar: `RELAY_TREE=off` nele desliga a árvore sem outro exe. */
function relayTreePublishEnabled(allowedByServer: boolean): boolean {
  return allowedByServer && (RELAY_TREE_FOR_USERS || relayQaMode());
}

/** Filhos por nó relay: o mesmo teto de `ai_router.rs`. */
const MAX_RELAY_CHILDREN = 3;
/** Intervalo da medição de quadros dos elos de relay. */
const RELAY_WATCH_MS = 500;
/** Junta entradas e avisos próximos num plano só. */
const RELAY_REPLAN_DELAY_MS = 120;
/** Pedido repetido ao host quando é ele o pai e nada chega. */
const RELAY_HOST_RETRY_MS = 2_000;
const RELAY_DIRECT_RETRY_MAX = 10;
const RELAY_DIRECT_RETRY_MS = 3_000;

/** Esteira E2E marca a página com `__telinhaRelayQa` para forçar a árvore. */
function relayQaMode(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean((window as Window & { __telinhaRelayQa?: unknown }).__telinhaRelayQa);
}
/** Player loopback do nó relay (offer interna do `relay_node.rs`). */
export const NATIVE_RELAY_LOCAL_VIEWER = '__local_self__';

type NativeRelayOfferOptions = {
  localRelayLoopback?: boolean;
  relayParentId?: string;
  streamPeerId?: string;
  sharerId?: string;
  transmissionId?: string;
  linkId?: string;
};

/** Causa interna do fechamento. `replace` vira `replaced` no pacote. */
type LinkCloseCause = 'leave' | 'replace' | 'failed';

function archivedCloseReason(cause: LinkCloseCause): SenderCloseReason {
  if (cause === 'replace') return 'replaced';
  if (cause === 'failed') return 'failed';
  return 'leave';
}

function displayScope(stream: MediaStream): ScopeStream {
  return {
    getAudioTracks: () => stream.getAudioTracks(),
    getVideoTracks: () => stream.getVideoTracks().map((track) => ({
      getSettings: () => ({ displaySurface: track.getSettings().displaySurface }),
    })),
    removeTrack: (track) => {
      for (const item of stream.getAudioTracks()) {
        if (item === track) stream.removeTrack(item);
      }
    },
  };
}

export interface StreamConfig {
  resolution: '2160' | '1080' | '720' | '480';
  frameRate: 30 | 60 | 15 | 5;
  audio: boolean;
  audioMode?: AudioMode;
  /** Quem pode assistir e ver a prévia. `channel` fica só no canal de voz. */
  audience?: 'room' | 'channel';
}

/** Resultado de uma troca de fonte durante a live. */
export interface SwitchSourceResult {
  /** A troca aconteceu. */
  ok: boolean;
  /** Motivo real quando não aconteceu (ou o aviso de áudio). */
  reason: string | null;
  /** Stream novo, quando a troca aconteceu. */
  stream: MediaStream | null;
  /** Superfície medida pelo navegador ("browser"/"window"/"monitor"). */
  surface: string | null;
}

export const RESOLUTION_MAP: Record<string, { width: number; height: number }> = {
  '2160': { width: 3840, height: 2160 },
  '1080': { width: 1920, height: 1080 },
  '720': { width: 1280, height: 720 },
  '480': { width: 854, height: 480 },
};

/**
 * Teto de bitrate da resolução ESCOLHIDA (bits/s), não do tamanho medido da
 * captura. Uma janela de 1078×730 com 1080p pedido continua com 8 Mbps: o
 * encoder pode gastar esse teto nos pixels que a janela tem. O ABR só mexe
 * nesse teto por FPS ou por limitação de banda, nunca pelo tamanho do frame.
 */
const BITRATE_MAP: Record<string, number> = {
  '2160': 16_000_000,
  '1080': 8_000_000,
  '720': 4_000_000,
  '480': 2_000_000,
};

function peerIceConfig(): RTCConfiguration {
  return peerRtcConfiguration(iceServersFromEnv(readTurnEnv()));
}

/** Visão compatível. Campos medidos usam null quando o navegador não expõe o dado. */
export interface ConnectionStats {
  role: 'sender' | 'receiver';
  videoCodec: string;
  audioCodec: string;
  videoBitrate: number | null;
  audioBitrate: number | null;
  /** FPS medido da direção desta extremidade. Zero permanece zero. */
  fps: number | null;
  width: number | null;
  height: number | null;
  packetLoss: number | null;
  packetLossRate: number | null;
  roundTripTime: number | null;
  hasAudio: boolean;
  /** Milissegundos. null se o navegador não expôs jitter na direção certa. */
  jitter: number | null;
  timestamp: number;
  adaptiveState?: string;
}

type OnStreamCallback = (info: StreamInfo) => void;
type OnStreamEndCallback = (peerId: string) => void;

/** Id estável da árvore desta live. O mesmo peer sempre cai na mesma árvore. */
function streamIdFor(peerId: string): number {
  let hash = 2166136261;
  for (let index = 0; index < peerId.length; index += 1) {
    hash ^= peerId.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export class WebRTCManager {
  private signal: SignalingClient;
  /** Conexões indexadas por `papel:peerId` — os dois sentidos coexistem (ver lib/links.ts). */
  private connections = new Map<string, RTCPeerConnection>();
  /** `disconnected` volta sozinho (tela cheia, troca de rede). Só fecha se permanecer. */
  private linkDropTimers = new Map<string, number>();
  /** Candidatos que chegaram antes de `setRemoteDescription`. A chave é `papel:peerId`. */
  private earlyIce = new Map<string, RTCIceCandidateInit[]>();
  /** Cópia local só no WebView2: o stream do ontrack não pinta no app. */
  private syntheticStreams = new Map<string, MediaStream>();
  /** Stream original do ontrack, reutilizado pelo player no navegador. */
  private realStreams = new Map<string, MediaStream>();
  /** O palco re-renderiza quando o MediaStream remoto ganha faixas novas. */
  private readonly receiverStreamListeners = new Map<string, Set<() => void>>();
  private localStream: MediaStream | null = null;
  /** Canvas de janela de aplicativo, ligado só enquanto a altura nativa está abaixo do alvo. Aba não usa. */
  private surfacePump: SurfaceFramePump | null = null;
  private scaleChain: Promise<void> = Promise.resolve();
  /** Descarta um ajuste de escala que ainda estava na fila da fonte anterior. */
  private scaleEpoch = 0;
  private stoppingShare = false;
  private stopPreviewCapture: StreamPreviewControls | null = null;
  private readonly roomPeerIds = new Set<string>();
  /** Espectadores que já pediram ou têm conexão sender ativa. */
  private readonly previewWatchingPeers = new Set<string>();
  /** O encode nativo usa o socket desta sala. Answer e ICE dessa live não abrem PeerConnection. */
  private nativeHost = false;
  private shareAudience: 'room' | 'channel' = 'room';
  private currentConfig: StreamConfig = { resolution: '1080', frameRate: 30, audio: true, audioMode: 'source' };
  private myPeerId = '';
  private onStream: OnStreamCallback;
  private onStreamEnd: OnStreamEndCallback;
  private unsubSignal: (() => void) | null = null;
  private notifiedPeers = new Set<string>();
  public hasAudioTrack = false;
  public onAudioStatus?: (captured: boolean) => void;
  private audioCapture = {
    requested: false,
    audioMode: null as AudioMode | null,
    trackCount: 0,
    returnedTracks: null as number | null,
    readyState: null as string | null,
    enabled: null as boolean | null,
    muted: null as boolean | null,
    displaySurface: null as string | null,
    policy: null as string | null,
    discardReason: null as string | null,
    message: null as string | null,
    format: null as ReturnType<typeof readAudioCapture>,
  };
  /** Contexto de áudio por `papel:peerId`. */
  private audioLink = new Map<string, AudioLinkContext>();
  /** Quantidade de faixas de áudio remotas por `papel:peerId`. */
  private remoteAudioTracks = new Map<string, number>();
  private watchedRemoteStreams = new WeakSet<MediaStream>();
  private pendingAudioEvents: { severity: 'info' | 'atenção' | 'crítico'; message: string; data: Record<string, number | string | null> }[] = [];
  private captureProbe: CaptureProbe | null = null;
  private encoderProbes = new Map<string, EncoderProbe>();
  /** Controladores de ABR por `papel:peerId`. */
  private abrControllers = new Map<string, AdaptiveBitrateController>();
  /** Monitores de diagnóstico por `papel:peerId`. */
  private monitors = new Map<string, ConnectionMonitor>();
  // Aviso ao servidor (diário do Render): se a imagem da live chegou, uma vez por tentativa de assistir.
  private watchReporter = createWatchReporter({
    send: (msg) => { if (this.signal.connected) this.signal.send(msg); },
    probe: (sharerId) => this.probeWatch(sharerId),
    now: () => Date.now(),
    setTimer: (fn, ms) => window.setTimeout(fn, ms),
    clearTimer: (timer) => window.clearTimeout(timer as number),
  });
  /**
   * Relatório final das conexões de envio que fecharam com o diagnóstico aberto.
   * Até 10, da mais antiga à mais nova. Fechar o diagnóstico apaga a lista.
   */
  private closedSenders: ClosedSenderConnection[] = [];
  private stopRecordingListener: (() => void) | null = null;
  private readonly sessionId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `s_${Date.now().toString(36)}`;
  private diagnosticsListeners = new Set<() => void>();
  private readonly timeline: SessionTimeline;
  private readonly desktopPeers = new Set<string>();
  /** Autorização do servidor para publicar a árvore, dada ao entrar na sala. */
  private relayTreeAllowed = false;
  private readonly relayAnnouncements = new Map<string, {
    relayProtocol?: number;
    relayOptOut?: boolean;
    uploadKbps: number;
    cpuPercent: number;
    loopGapMs?: number;
    activeChildren: number;
    isDesktop: boolean;
    isCurrentlyBroadcasting: boolean;
    activeRelayedStreams: number;
    relayFailedLinks: { sharerId: string; parentId: string }[];
    relayReadyLinks: { sharerId: string; parentId: string }[];
    relayVideoSharerIds: string[];
    relayNodeSharerId?: string;
  }>();
  /** Pais que falharam há menos de um minuto, por live. */
  private readonly relayCooldowns = new RelayCooldowns();
  /** Quadros medidos em cada elo de relay (loopback do nó ou pai remoto). */
  private readonly relayWatches = new Map<string, { pc: RTCPeerConnection; watch: RelayWatch; received: number; decoded: number }>();
  /** Pai que o nó relay desta máquina confirmou estar usando, por live. */
  private readonly relayNodeActiveParent = new Map<string, string>();
  /** Sem imagem até este instante, pede o direto ao host. */
  private readonly relayRescueAt = new Map<string, number>();
  /** Lives com quadros chegando agora por um elo da árvore. */
  private relayVideoSharers = new Set<string>();
  private readonly relayHostAskedAt = new Map<string, number>();
  /** `<video>` fora da tela que faz o navegador decodificar o elo ainda em prova. */
  private readonly relayProbes = new Map<string, HTMLVideoElement>();
  private relayWatchTimer: number | null = null;
  private relayReplanTimer: number | null = null;
  /** Lives em que o relay já entrega e o direto foi largado (anunciado na telemetria). */
  /** Lives cujo relay já entrega aqui, e por qual pai. */
  private readonly relayReadySharers = new Map<string, string>();
  /** Troca sem corte em andamento: live → pai em teste, com o direto ainda exibido. */
  private readonly pendingRelaySwitch = new Map<string, string>();
  /** Vídeo do pai segurado até entregar quadros (o direto segue na tela). */
  private readonly heldRelayVideo = new Map<string, { key: string; track: MediaStreamTrack; carried?: MediaStream }>();
  /** Pai que entrega a live depois da troca (para voltar ao direto se ele sair). */
  private readonly relayActiveParent = new Map<string, string>();
  /** Volta ao direto em curso: o pai do relay segue na tela até o direto entregar. */
  private readonly directReturn = new Map<string, string>();
  /** Vídeo do direto que voltou, à espera de quadros para ir à tela. */
  private readonly heldDirectVideo = new Map<string, { key: string; track: MediaStreamTrack; carried?: MediaStream }>();
  /** Última medida do caminho host → espectador, por peer (eleição do relay). */
  private readonly measuredPaths = new Map<string, MeasuredPath>();
  /** Pares `filho|pai` cujo "relay pronto" já foi repassado ao host nativo. */
  private readonly relayReadyForwarded = new Set<string>();
  /** Prazo do relay por live: `sharerId|parentId` já armado e o timer. */
  private readonly relayPathDeadlines = new Map<string, { token: string; timer: number }>();
  private readonly relayChannels = new Map<string, RTCDataChannel>();
  private readonly relayPumps = new Map<string, { stop: () => void }>();
  private readonly fanoutPcs = new Map<string, RTCPeerConnection>();
  private readonly uplinkCaps = new Map<string, number>();
  private readonly uplinkAppliedAt = new Map<string, number>();
  private relayPlan: RelayPlan | null = null;
  /** Uma árvore por transmissão. A chave é o `streamId` daquela live. */
  private readonly relayPlans = new Map<number, RelayPlan>();
  private relayTimer: ReturnType<typeof setInterval> | null = null;
  /** Quem saiu da sala não volta para o motor até entrar de novo. */
  private readonly departedPeers = new Set<string>();
  /** Quem pediu a minha live e ainda assiste: só essas pessoas entram na árvore de relay. */
  private readonly liveViewerIds = new Set<string>();
  /** Lives que esta pessoa fechou: o plano de relay não pode reabri-las. */
  private readonly leftLives = new Set<string>();
  /** Invalida um relay-plan que ainda estava sendo calculado. */
  private planGeneration = 0;
  private relaySeq = 0;
  /** Transmissões para as quais este desktop atua como nó relay nativo. */
  private readonly nativeRelaySharers = new Set<string>();
  /** Lives em que o próprio nó relay já foi ligado para o mpv (uma vez por live). */
  private readonly ownNodeWatched = new Set<string>();
  private readonly nativeRelayConfig = new Map<string, string>();
  /** Nó relay ainda abrindo (socket e STUN): o direto segue na tela até ele ficar pronto. */
  private readonly relayNodeStarting = new Set<string>();
  /** Sharer cuja rota direta foi fechada; aguarda offer do nó relay pai (sem alerta P2P). */
  private readonly awaitingRelayParentOffer = new Set<string>();
  /** Folha atrás do relay que já avisou o host para cortar o direto (make-before-break). */
  private readonly relayPathReadyAnnounced = new Set<string>();
  /** Serializa o IPC do jitter buffer para os quadros saírem na ordem. */
  private relayIpc: Promise<void> = Promise.resolve();
  private readonly receiverStallTimers = new Map<string, number>();
  private readonly receiverStallAnnounced = new Set<string>();
  /** Vigia de mídia parada no meio da live (ver `receiverMediaWatchdog`). */
  private readonly mediaWatch = new Map<string, MediaWatchState>();
  private mediaWatchTimer: number | null = null;
  private readonly senderOfferTurn = new Map<string, Promise<void>>();
  /** Serializa as ofertas recebidas por peer: sem isso, ofertas em rajada abrem dezenas de PCs. */
  private readonly receiverOfferTurn = new Map<string, Promise<void>>();
  /** Pedido de quadro novo (IDR) quando o ICE conecta e a faixa continua muda. */
  private readonly receiverKeyframeTimers = new Map<string, number>();
  private readonly receiverKeyframeRequestedAt = new Map<string, number>();
  /** Primeira leitura de inbound-rtp já registrada por conexão receptora. */
  private readonly receiverInboundStatsLogged = new WeakSet<RTCPeerConnection>();
  private readonly chatFileBridge: ChatFileBridge;
  private readonly roomComms: RoomCommsManager;

  constructor(
    signal: SignalingClient,
    onStream: OnStreamCallback,
    onStreamEnd: OnStreamEndCallback,
    now?: () => number,
  ) {
    this.signal = signal;
    this.onStream = onStream;
    this.onStreamEnd = onStreamEnd;
    this.timeline = new SessionTimeline(now);
    this.applyDiagnosticsRecording(isDiagnosticsRecording());
    this.stopRecordingListener = onDiagnosticsRecordingChange((recording) => this.applyDiagnosticsRecording(recording));
    this.chatFileBridge = new ChatFileBridge(signal);
    this.roomComms = new RoomCommsManager(signal);
    if (typeof window !== 'undefined') {
      this.mediaWatchTimer = window.setInterval(() => void this.checkReceiverMedia(), 2000);
      this.relayWatchTimer = window.setInterval(() => void this.watchRelayPaths(), RELAY_WATCH_MS);
    }
  }

  /**
   * Live que parou de chegar com a conexão ainda "connected": nem vídeo nem áudio há 8 s.
   * Pede uma conexão nova ao transmissor (o mesmo caminho do botão Reconectar).
   */
  private async checkReceiverMedia() {
    const now = Date.now();
    for (const key of [...this.mediaWatch.keys()]) {
      if (!this.connections.has(key)) this.mediaWatch.delete(key);
    }
    for (const [key, pc] of [...this.connections]) {
      const parsed = parseLinkKey(key);
      if (parsed?.role !== 'receiver' || this.awaitingRelayParentOffer.has(parsed.peerId)) continue;
      let videoPackets = 0;
      let audioPackets = 0;
      let framesDecoded: number | null = null;
      try {
        const report = await pc.getStats();
        report.forEach((stat) => {
          if (stat.type !== 'inbound-rtp') return;
          const packets = Number((stat as { packetsReceived?: number }).packetsReceived ?? 0);
          if ((stat as { kind?: string }).kind === 'video') {
            videoPackets += packets;
            const decoded = (stat as { framesDecoded?: number }).framesDecoded;
            if (typeof decoded === 'number') framesDecoded = (framesDecoded ?? 0) + decoded;
          }
          else if ((stat as { kind?: string }).kind === 'audio') audioPackets += packets;
        });
      } catch {
        continue;
      }
      if (this.connections.get(key) !== pc) continue;
      // Janela escondida pode não decodificar: isso não é imagem travada.
      if (document.visibilityState !== 'visible') framesDecoded = null;
      const sample = { at: now, ice: pc.iceConnectionState, videoPackets, audioPackets, framesDecoded };
      const previous = this.mediaWatch.get(key);
      if (!previous) {
        this.mediaWatch.set(key, initialMediaWatch(sample));
        continue;
      }
      const { state, reconnect } = stepMediaWatch(previous, sample);
      this.mediaWatch.set(key, state);
      if (reconnect) {
        console.warn(`[WebRTC] live de ${parsed.peerId} parou (sem mídia ou com a imagem travada) com a conexão ativa: reconectando`);
        // A conexão nova começa do zero e só volta a ser vigiada depois que o áudio fluir nela.
        this.mediaWatch.delete(key);
        // Pelo relay, o par desta conexão não é quem transmite: volta ao direto da live certa.
        if (parsed.peerId === NATIVE_RELAY_LOCAL_VIEWER) this.leaveOwnRelayNode();
        else if (!this.relayParentLost(parsed.peerId)) this.reconnectReceiver(parsed.peerId);
      }
    }
  }

  registerChatFile(fileId: string, file: File) {
    this.chatFileBridge.registerFile(fileId, file);
  }

  discardChatFile(fileId: string) {
    this.chatFileBridge.discardFile(fileId);
  }

  downloadChatFile(
    peerId: string,
    attachment: ChatFileAttachmentMeta,
    onProgress: (pct: number) => void,
  ): Promise<Blob> {
    return this.chatFileBridge.downloadFromPeer(peerId, attachment, onProgress);
  }

  cancelChatFileDownload(fileId: string) {
    this.chatFileBridge.cancelDownload(fileId);
  }

  setMyPeerId(id: string) {
    this.myPeerId = id;
    this.roomComms.setMyPeerId(id);
  }

  subscribeRoomComms(cb: () => void): () => void {
    return this.roomComms.subscribe(cb);
  }

  getRoomCommsSnapshot(): RoomCommsSnapshot {
    return this.roomComms.getSnapshot();
  }

  toggleRoomMic(): void {
    this.roomComms.toggleMic();
  }

  toggleRoomCam(): void {
    this.roomComms.toggleCam();
  }

  setRoomCamEnabled(on: boolean): void {
    this.roomComms.setCamEnabled(on);
  }

  toggleRoomPtt(): void {
    this.roomComms.togglePttMode();
  }

  setRoomCommsAppAudioMuted(muted: boolean): void {
    this.roomComms.setAppAudioMuted(muted);
  }

  setPeerVoiceVolume(peerId: string, percent: number): void {
    this.roomComms.setPeerVoiceVolume(peerId, percent);
  }

  setAudiblePeers(ids: readonly string[] | null): void {
    this.roomComms.setAudiblePeers(ids);
  }

  reloadRoomCommsSettings(): void {
    this.roomComms.reloadSettings();
  }

  syncRoomCommsPeers(remotePeerIds: string[]): void {
    void this.roomComms.onRoomJoined(remotePeerIds);
  }

  setShareAudience(audience: 'room' | 'channel') {
    this.shareAudience = audience === 'channel' ? 'channel' : 'room';
  }

  private announceSharing() {
    this.signal.send({ type: 'start-sharing', audience: this.shareAudience });
  }

  /** Outra pessoa começou a transmitir: ela sai já do papel de repassar a minha live. */
  private noteSharingStarted(peerId: string) {
    const known = this.relayAnnouncements.get(peerId);
    if (!known || known.isCurrentlyBroadcasting) return;
    known.isCurrentlyBroadcasting = true;
    if (this.liveViewerIds.has(peerId)) this.scheduleReplan();
  }

  setNativeHost(active: boolean) {
    this.nativeHost = active;
    // A próxima live começa com pedidos novos.
    if (!active) this.liveViewerIds.clear();
  }

  startListening() {
    this.unsubSignal = this.signal.onMessage((msg) => {
      this.handleSignalMessage(msg);
    });
    this.startRelayLoop();
  }

  stopListening() {
    this.unsubSignal?.();
    this.unsubSignal = null;
    this.stopRelayLoop();
    this.closeFanouts();
  }

  /**
   * Captura a tela do usuário
   */
  async startScreenShare(config?: StreamConfig, prepared?: MediaStream): Promise<MediaStream> {
    if (prepared) return this.startPreparedShare(config, prepared);
    // Celular e endereços sem HTTPS não têm getDisplayMedia: falha aqui com
    // mensagem clara em vez de um TypeError genérico na captura.
    assertScreenShareSupported();

    const cfg = config || this.currentConfig;
    const mode = audioModeFromConfig(cfg);
    this.currentConfig = { ...cfg, audio: mode !== 'off', audioMode: mode };

    const res = RESOLUTION_MAP[cfg.resolution];
    const fps = cfg.frameRate;

    // O seletor ainda não disse a superfície. Sem width/height, janela e aba
    // não nascem cortadas. A tela inteira recebe o teto depois, em applyConstraints.
    const captured = await requestDisplayMedia(
      getDisplayMediaWithSystemAudio,
      captureFrameRateConstraints(fps),
      mode,
    );

    const stream = captured.stream as MediaStream;
    const surface = readDisplaySurface(displayScope(stream));
    const videoTrack = stream.getVideoTracks()[0] ?? null;
    if (videoTrack) {
      videoTrack.contentHint = 'motion';
      await this.applySurfaceConstraints(videoTrack, surface);
    }

    let pump: SurfaceFramePump | null = null;
    if (scalesWithCanvas(surface) && videoTrack) {
      try {
        pump = await SurfaceFramePump.start(videoTrack, res, fps);
        if (pump.needsUpscale) pump.engage();
      } catch (error) {
        pump?.stop();
        stream.getTracks().forEach((track) => track.stop());
        throw error;
      }
    }

    commitPreparedShare({
      stream: displayScope(stream),
      mode,
      scopeUnsupported: captured.audioScopeFallback,
      windowAudioFallback: captured.windowAudioFallback,
      systemAudioNode: hasSystemAudio(stream),
      assignLocal: (_ready, prepared) => {
        this.surfacePump = pump;
        const outboundVideo = pump?.engaged ? pump.track : videoTrack;
        this.localStream = outboundVideo
          ? new MediaStream([outboundVideo, ...stream.getAudioTracks()])
          : stream;
        this.notePreparedAudio(stream, mode, prepared);
        this.bindCaptureTrack(this.localStream.getVideoTracks()[0] ?? null, surface);
        pump?.watch(() => this.queueSurfaceScale());
        if (pump) this.queueSurfaceScale();
      },
      startSharing: () => {
        this.announceSharing();
        this.timeline.transmissionStarted();
      },
    });
    this.restartPreviewCapture();
    return this.localStream ?? stream;
  }

  private previewCaptureNeeded(): boolean {
    return streamPreviewCaptureNeeded(this.myPeerId, this.roomPeerIds, this.previewWatchingPeers);
  }

  private syncRoomPeers(peerIds: Iterable<string>) {
    this.roomPeerIds.clear();
    for (const id of peerIds) {
      if (id) this.roomPeerIds.add(id);
    }
    if (this.myPeerId) this.roomPeerIds.add(this.myPeerId);
  }

  private restartPreviewCapture() {
    this.stopPreviewCapture?.stop();
    this.stopPreviewCapture = null;
    if (!this.localStream || this.nativeHost || !this.signal.connected) return;
    this.stopPreviewCapture = startLocalStreamPreview(
      (msg) => this.signal.send(msg),
      this.localStream,
      () => this.previewCaptureNeeded(),
    );
  }

  private burstStreamPreview(delayMs = PREVIEW_INITIAL_DELAY_MS) {
    if (!this.localStream || this.nativeHost) return;
    this.stopPreviewCapture?.publishBurst(delayMs);
  }

  /** Thumbnail 320×180 do WGC (Rust) — republica no WebSocket da sala para preview e hover. */
  publishNativeStreamPreview(dataUrl: string, width: number, height: number, fps?: number | null) {
    if (!this.nativeHost || !this.signal.connected) return;
    if (!dataUrl.startsWith('data:image/jpeg;base64,')) return;
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
    this.signal.send({
      type: 'stream-preview',
      dataUrl,
      width: Math.round(width),
      height: Math.round(height),
      fps: fps ?? null,
    });
  }

  stopScreenShare() {
    if (this.stoppingShare) return;
    this.stoppingShare = true;
    try {
      this.stopPreviewCapture?.stop();
      this.stopPreviewCapture = null;
      const pump = this.surfacePump;
      this.surfacePump = null;
      pump?.stop();
      if (this.localStream) {
        this.localStream.getTracks().forEach(t => t.stop());
        this.localStream = null;
      }
    // Só fecha as conexões de papel `sender` (as que EU transmito). As de
    // papel `receiver` — as lives que eu estava assistindo — continuam vivas.
    for (const key of [...this.connections.keys()]) {
      const parsed = parseLinkKey(key);
      if (!parsed || parsed.role !== 'sender') continue;
      this.closeLink(parsed.role, parsed.peerId);
    }

    this.signal.send({ type: 'stop-sharing' });
    this.audioCapture = {
      requested: false,
      audioMode: null,
      trackCount: 0,
      returnedTracks: null,
      readyState: null,
      enabled: null,
      muted: null,
      displaySurface: null,
      policy: null,
      discardReason: null,
      message: null,
      format: null,
    };
    this.hasAudioTrack = false;
    this.pendingAudioEvents = [];
    this.captureProbe = null;
    this.encoderProbes.clear();
    } finally {
      this.stoppingShare = false;
    }
  }

  /**
   * Troca a fonte capturada (aba / janela / tela) SEM derrubar os
   * espectadores: novo `getDisplayMedia` + `replaceTrack` nos senders, sem
   * renegociar.
   *
   * O navegador decide o que capturar: a escolha da UI é só uma dica
   * (`displaySurface`). Se o navegador recusar a dica, a captura é refeita sem
   * ela — o áudio continua o mesmo. `audio: true` e as constraints de
   * processamento só depois da captura (docs/audio.md).
   *
   * Quando nada pode ser trocado, a fonte atual continua valendo e o motivo
   * real volta no `reason`.
   *
   * Uma troca que dá certo apaga o canvas e o Worker da fonte anterior, mede
   * a altura da fonte nova do zero e reaplica vídeo e áudio em cada conexão
   * que está transmitindo. Aba e janela voltam com `contentHint` `motion`.
   */
  async switchSource(source: DisplaySource): Promise<SwitchSourceResult> {
    try {
      assertScreenShareSupported();
    } catch (error) {
      return { ok: false, reason: describeSwitchError(error), stream: null, surface: null };
    }

    const mode = audioModeFromConfig(this.currentConfig);
    const res = RESOLUTION_MAP[this.currentConfig.resolution];
    const fps = this.currentConfig.frameRate;
    const base: Record<string, unknown> = captureFrameRateConstraints(fps);

    const capture = (video: Record<string, unknown>, fallbackToVideoOnly?: boolean) =>
      requestDisplayMedia(
        getDisplayMediaWithSystemAudio,
        video,
        mode,
        { fallbackToVideoOnly },
      );

    let captured: { stream: MediaStream; audioScopeFallback: boolean; windowAudioFallback: boolean };
    try {
      captured = await capture({ ...base, displaySurface: source }, false);
    } catch (error) {
      const name = errorNameOf(error);
      try {
        if (name === 'OverconstrainedError') {
          // O navegador recusou a dica de superfície: repete sem ela, com o
          // mesmo escopo de áudio.
          captured = await capture(base, false);
        } else if (name === 'NotSupportedError' || name === 'TypeError') {
          // O navegador não oferece opções suficientes: cai para vídeo só.
          captured = await capture(base);
        } else {
          throw error;
        }
      } catch (retryError) {
        return { ok: false, reason: describeSwitchError(retryError), stream: null, surface: null };
      }
    }

    const stream = captured.stream as MediaStream;
    const scope = displayScope(stream);
    const surface = readDisplaySurface(scope);
    const decision = captured.audioScopeFallback
      ? {
          keepAudio: false,
          policy: 'scope-unsupported',
          message: 'Navegador não oferece opções suficientes para garantir o escopo solicitado. A transmissão segue só com vídeo.',
        }
      : decideAudioScope(mode, surface, {
        windowAudioFallback: captured.windowAudioFallback,
        systemAudioNode: hasSystemAudio(stream),
      });
    const audioCounts = stripDisallowedAudio(scope, decision.keepAudio);
    const audioMessage = decision.keepAudio && audioCounts.kept === 0
      ? captureUnavailableMessage(surface === 'unknown' ? null : surface)
      : decision.message;

    const videoTrack = stream.getVideoTracks()[0];
    if (videoTrack) videoTrack.contentHint = 'motion';
    if (!videoTrack) {
      stream.getTracks().forEach((track) => track.stop());
      return {
        ok: false,
        reason: 'O navegador devolveu a captura sem faixa de vídeo. A fonte atual continua valendo.',
        stream: null,
        surface,
      };
    }

    await this.applySurfaceConstraints(videoTrack, surface);
    let newPump: SurfaceFramePump | null = null;
    if (scalesWithCanvas(surface)) {
      try {
        newPump = await SurfaceFramePump.start(videoTrack, res, fps);
        if (newPump.needsUpscale) newPump.engage();
      } catch (error) {
        newPump?.stop();
        stream.getTracks().forEach((track) => track.stop());
        return { ok: false, reason: describeSwitchError(error), stream: null, surface };
      }
    }
    const outboundVideo = newPump?.engaged ? newPump.track : videoTrack;
    const outbound = new MediaStream([outboundVideo, ...stream.getAudioTracks()]);
    const sendVideo = outbound.getVideoTracks()[0] ?? videoTrack;
    const hint = contentHintForSurface(surface === 'unknown' ? null : surface);
    sendVideo.contentHint = hint;

    // Vídeo: cada sender recebe o seu próprio clone (encoder independente).
    // Áudio: uma track só, compartilhada — e `null` quando o escopo não
    // permite áudio.
    const videoSenders: TrackSenderLike[] = [];
    const audioSenders: TrackSenderLike[] = [];
    for (const [key, pc] of [...this.connections.entries()]) {
      const parsed = parseLinkKey(key);
      if (!parsed || parsed.role !== 'sender') continue;
      for (const sender of pc.getSenders()) {
        if (sender.track?.kind === 'video') videoSenders.push(sender);
      }
      audioSenders.push(...audioSendersOf(pc));
    }

    const previousStream = this.localStream;
    const oldVideoTrack = previousStream?.getVideoTracks()[0] ?? null;
    const videoReport = await replaceTrackOnSenders(videoSenders, () => {
      const clone = sendVideo.clone();
      clone.contentHint = hint;
      return clone;
    });
    if (videoReport.attempted > 0 && videoReport.replaced === 0) {
      // Nenhuma conexão aceitou: a fonte atual continua valendo.
      if (newPump) {
        newPump.stop();
        stream.getAudioTracks().forEach((track) => track.stop());
      } else {
        stream.getTracks().forEach((track) => track.stop());
      }
      return {
        ok: false,
        reason: 'Nenhuma conexão aceitou a nova fonte. A fonte atual continua valendo.',
        stream: null,
        surface,
      };
    }

    const newAudioTrack = stream.getAudioTracks()[0] ?? null;
    await replaceTrackOnSenders(audioSenders, newAudioTrack);
    this.refreshAudioSenderLinks();

    // Descarta o que sobrou (clone antigo e faixa antiga) e só o que não está
    // mais em uso por nenhum sender.
    const inUse = new Set<MediaStreamTrack>();
    for (const [key, pc] of [...this.connections.entries()]) {
      const parsed = parseLinkKey(key);
      if (!parsed || parsed.role !== 'sender') continue;
      for (const sender of pc.getSenders()) {
        if (sender.track) inUse.add(sender.track);
      }
    }
    if (oldVideoTrack) oldVideoTrack.onended = null;
    if (oldVideoTrack && !inUse.has(oldVideoTrack)) oldVideoTrack.stop();
    if (previousStream) {
      for (const track of previousStream.getTracks()) {
        if (!inUse.has(track)) track.stop();
      }
    }

    const previousPump = this.surfacePump;
    this.scaleEpoch += 1;
    this.surfacePump = null;
    previousPump?.stop();
    this.surfacePump = newPump;
    this.localStream = outbound;
    this.hasAudioTrack = outbound.getAudioTracks().length > 0;
    this.audioCapture.requested = mode !== 'off';
    this.audioCapture.audioMode = mode;
    this.audioCapture.displaySurface = surface === 'unknown' ? null : surface;
    this.audioCapture.policy = decision.policy;
    this.audioCapture.returnedTracks = audioCounts.returned;
    this.audioCapture.trackCount = outbound.getAudioTracks().length;
    this.audioCapture.message = audioMessage;
    this.audioCapture.discardReason = this.hasAudioTrack ? null : audioMessage;
    this.bindCaptureTrack(sendVideo, surface);
    this.applyHintToSenders(hint);
    newPump?.watch(() => this.queueSurfaceScale());
    if (newPump) this.queueSurfaceScale();
    await this.scaleChain;
    await this.reconfigureActiveSenders();
    console.info('[WebRTC] Fonte trocada', { surface, decisão: decision.policy, hint, canvas: newPump?.engaged ?? false });

    return { ok: true, reason: decision.message, stream: outbound, surface };
  }

  /**
   * Troca a fonte por um MediaStream já montado (captura nativa do desktop).
   * O caminho do navegador continua em `switchSource`.
   */
  async switchScreenShare(prepared: MediaStream, config?: StreamConfig): Promise<SwitchSourceResult> {
    if (config) {
      const nextMode = prepared.getAudioTracks().length > 0 && config.audio !== false
        ? (config.audioMode && config.audioMode !== 'off' ? config.audioMode : 'system')
        : 'off';
      this.currentConfig = { ...config, audio: nextMode !== 'off', audioMode: nextMode };
    }
    const mode = audioModeFromConfig(this.currentConfig);
    const videoTrack = prepared.getVideoTracks()[0];
    if (!videoTrack) {
      prepared.getTracks().forEach((track) => track.stop());
      return {
        ok: false,
        reason: 'A captura nativa não devolveu faixa de vídeo. A fonte atual continua valendo.',
        stream: null,
        surface: null,
      };
    }
    videoTrack.contentHint = 'motion';
    const preparedAudio = this.scopeNativeAudio(prepared, mode);
    const surface = preparedAudio.surface;
    const sendVideo = prepared.getVideoTracks()[0] ?? videoTrack;
    const hint = contentHintForSurface(surface === 'unknown' ? null : surface);
    sendVideo.contentHint = hint;

    const videoSenders: TrackSenderLike[] = [];
    const audioSenders: TrackSenderLike[] = [];
    for (const [key, pc] of [...this.connections.entries()]) {
      const parsed = parseLinkKey(key);
      if (!parsed || parsed.role !== 'sender') continue;
      for (const sender of pc.getSenders()) {
        if (sender.track?.kind === 'video') videoSenders.push(sender);
      }
      audioSenders.push(...audioSendersOf(pc));
    }

    const previousStream = this.localStream;
    const oldVideoTrack = previousStream?.getVideoTracks()[0] ?? null;
    const videoReport = await replaceTrackOnSenders(videoSenders, () => {
      const clone = sendVideo.clone();
      clone.contentHint = hint;
      return clone;
    });
    if (videoReport.attempted > 0 && videoReport.replaced === 0) {
      prepared.getTracks().forEach((track) => track.stop());
      return {
        ok: false,
        reason: 'Nenhuma conexão aceitou a nova fonte. A fonte atual continua valendo.',
        stream: null,
        surface: surface === 'unknown' ? null : surface,
      };
    }

    await replaceTrackOnSenders(audioSenders, prepared.getAudioTracks()[0] ?? null);
    this.refreshAudioSenderLinks();

    const inUse = new Set<MediaStreamTrack>();
    for (const [key, pc] of [...this.connections.entries()]) {
      const parsed = parseLinkKey(key);
      if (!parsed || parsed.role !== 'sender') continue;
      for (const sender of pc.getSenders()) {
        if (sender.track) inUse.add(sender.track);
      }
    }
    if (oldVideoTrack) oldVideoTrack.onended = null;
    if (oldVideoTrack && !inUse.has(oldVideoTrack)) oldVideoTrack.stop();
    if (previousStream) {
      for (const track of previousStream.getTracks()) {
        if (!inUse.has(track)) track.stop();
      }
    }

    const previousPump = this.surfacePump;
    this.scaleEpoch += 1;
    this.surfacePump = null;
    previousPump?.stop();
    this.localStream = prepared;
    this.notePreparedAudio(prepared, mode, preparedAudio);
    this.bindCaptureTrack(sendVideo, surface === 'unknown' ? null : surface);
    await this.reconfigureActiveSenders();
    return {
      ok: true,
      reason: preparedAudio.message,
      stream: prepared,
      surface: surface === 'unknown' ? null : surface,
    };
  }

  /**
   * Troca o frame rate da live SEM derrubar o compartilhamento.
   *
   * Mesmo padrão de `setStreamResolution`: cada conexão de papel `sender`
   * recebe o seu `setParameters` (maxFramerate/degradationPreference) com
   * try/catch individual. Devolve false só quando nenhuma conexão aceitou —
   * nesse caso o valor anterior continua valendo e a UI avisa.
   */
  async setStreamFrameRate(frameRate: StreamConfig['frameRate']): Promise<boolean> {
    const previous = this.currentConfig.frameRate;
    this.currentConfig = { ...this.currentConfig, frameRate };

    if (this.surfacePump?.engaged) {
      const swapped = await this.swapSurfaceFrameRate(frameRate);
      if (!swapped) {
        this.currentConfig = { ...this.currentConfig, frameRate: previous };
        return false;
      }
    }

    let attempted = 0;
    let applied = 0;
    for (const [key, pc] of [...this.connections.entries()]) {
      const parsed = parseLinkKey(key);
      if (!parsed || parsed.role !== 'sender') continue;
      const videoSender = pc.getSenders().find((sender) => sender.track?.kind === 'video');
      if (!videoSender) continue;
      attempted += 1;
      try {
        const params = videoSender.getParameters();
        if (!params.encodings || params.encodings.length === 0) {
          params.encodings = [{}];
        }
        params.encodings[0].maxFramerate = frameRate;
        params.encodings[0].scaleResolutionDownBy = this.currentScaleDown();
        // Com banda, resolução e FPS ficam. balanced só cede um dos dois quando a rede aperta.
        // @ts-ignore - degradationPreference exists but TypeScript doesn't know about it
        params.degradationPreference = VIDEO_DEGRADATION_PREFERENCE;
        await videoSender.setParameters(params);
        applied += 1;
        console.info(`[WebRTC] ${frameRate} fps aplicado em ${key}`);
      } catch (error) {
        console.warn(`[WebRTC] Falha ao aplicar ${frameRate} fps em ${key}:`, error);
      }
    }

    if (attempted > 0 && applied === 0) {
      if (this.surfacePump?.engaged) await this.swapSurfaceFrameRate(previous);
      this.currentConfig = { ...this.currentConfig, frameRate: previous };
      return false;
    }

    if (this.surfacePump) {
      if (!this.surfacePump.engaged) this.surfacePump.setFrameRate(frameRate);
      try {
        await this.surfacePump.source.applyConstraints(captureFrameRateConstraints(frameRate));
      } catch (error) {
        console.warn('[WebRTC] Captura recusou o novo frame rate (best effort):', error);
      }
      return true;
    }

    // Só tentamos pela captura quando não sabemos o fps capturado — senão o
    // encoder voltaria a reduzir o que a captura já limitou.
    const track = this.localStream?.getVideoTracks()[0];
    if (track) {
      const capturedFps = track.getSettings().frameRate ?? null;
      if (capturedFps === null) {
        try {
          // applyConstraints substitui o conjunto inteiro: sem o `max` de
          // tamanho, a captura voltaria ao tamanho nativo.
          await track.applyConstraints(
            captureVideoConstraints(RESOLUTION_MAP[this.currentConfig.resolution], frameRate),
          );
        } catch (error) {
          console.warn('[WebRTC] Captura recusou o novo frame rate (best effort):', error);
        }
      }
    }

    return true;
  }

  requestStream(sharerId: string): boolean {
    if (!this.signal.connected) return false;
    this.leftLives.delete(sharerId);
    // Sem um nó relay nativo ativo para este sharer, o caminho é direto: a
    // espera por uma offer do relay não pode segurar este pedido.
    if (!this.nativeRelaySharers.has(sharerId)) {
      this.awaitingRelayParentOffer.delete(sharerId);
    }
    this.signal.send({ type: 'request-stream', sharerId });
    this.watchReporter.start(sharerId);
    // Quem transmite só põe na árvore quem já se anunciou: versões antigas não sabem receber de um pai.
    if (!isNativeStreamDesktop()) this.sendLeafTelemetry();
    return true;
  }

  /** Fecha o receptor e pede offer nova (sem F5) após falha de rota ICE/TURN. */
  reconnectReceiver(sharerId: string): boolean {
    if (!this.signal.connected) return false;
    this.leftLives.delete(sharerId);
    const key = linkKey('receiver', sharerId);
    this.receiverStallAnnounced.delete(key);
    this.clearReceiverStallGuard(key);
    this.closeLink('receiver', sharerId);
    this.earlyIce.delete(key);
    this.earlyIce.delete(`any:${sharerId}`);
    this.notifiedPeers.delete(sharerId);
    this.watchReporter.cancel(sharerId);
    this.signal.send({ type: 'request-stream', sharerId });
    this.watchReporter.start(sharerId);
    return true;
  }

  getReceiverStream(peerId: string): MediaStream | null {
    const key = linkKey('receiver', peerId);
    return this.syntheticStreams.get(key) ?? this.realStreams.get(key) ?? null;
  }

  subscribeReceiverStream(peerId: string, cb: () => void): () => void {
    let listeners = this.receiverStreamListeners.get(peerId);
    if (!listeners) {
      listeners = new Set();
      this.receiverStreamListeners.set(peerId, listeners);
    }
    listeners.add(cb);
    return () => {
      listeners?.delete(cb);
      if (listeners && listeners.size === 0) this.receiverStreamListeners.delete(peerId);
    };
  }

  private emitReceiverStreamListeners(peerId: string) {
    const listeners = this.receiverStreamListeners.get(peerId);
    if (!listeners) return;
    for (const cb of listeners) cb();
  }

  /** Propaga foto de perfil e apelido pela sinalização da sala. */
  updateRoomProfile(patch: { nickname?: string; discordSession?: string; avatarUrl?: string | null }) {
    if (!this.signal.connected) return;
    this.signal.send({ type: 'update-profile', ...patch });
  }

  /**
   * Deixa de receber a live de um peer (usado quando o tile é fechado na
   * grade): fecha só o papel `receiver` e devolve o slot de transmissão.
   */
  stopReceiving(peerId: string) {
    this.leftLives.add(peerId);
    this.watchReporter.cancel(peerId);
    this.ownNodeWatched.delete(peerId);
    // Pelo relay, o vídeo vem do pai: largá-lo aqui evita que o próximo plano peça
    // de volta uma live que a pessoa fechou.
    for (const parentId of [this.pendingRelaySwitch.get(peerId), this.relayActiveParent.get(peerId)]) {
      if (parentId) this.closeLink('receiver', parentId);
    }
    this.forgetRelaySwitch(peerId);
    this.relayReadySharers.delete(peerId);
    this.clearRelayPathDeadline(peerId);
    // Um nó relay esquecido aqui engolia a offer de quem voltasse à live: tela preta.
    if (this.nativeRelaySharers.has(peerId)) {
      this.closeLink('receiver', NATIVE_RELAY_LOCAL_VIEWER);
      void this.dropNativeRelayNode(peerId);
    }
    this.awaitingRelayParentOffer.delete(peerId);
    this.closeLink('receiver', peerId);
    if (this.signal.connected) {
      this.signal.send({ type: 'stop-watching', sharerId: peerId });
    }
  }

  destroy() {
    if (this.mediaWatchTimer !== null) window.clearInterval(this.mediaWatchTimer);
    this.mediaWatchTimer = null;
    if (this.relayWatchTimer !== null) window.clearInterval(this.relayWatchTimer);
    this.relayWatchTimer = null;
    if (this.relayReplanTimer !== null) window.clearTimeout(this.relayReplanTimer);
    this.relayReplanTimer = null;
    for (const sharerId of [...this.relayProbes.keys()]) this.dropRelayProbe(sharerId);
    this.mediaWatch.clear();
    this.watchReporter.destroy();
    // O nó vive no Rust: sem isto ele seguia repassando depois de a pessoa sair da sala.
    for (const sharerId of [...this.nativeRelaySharers]) void this.dropNativeRelayNode(sharerId);
    this.stopScreenShare();
    this.stopListening();
    // Encerramento da sessão: fecha os dois papéis de todos os peers.
    const peerIds = new Set<string>();
    for (const key of [...this.connections.keys()]) {
      const parsed = parseLinkKey(key);
      if (parsed) peerIds.add(parsed.peerId);
    }
    for (const peerId of peerIds) {
      this.closePeer(peerId);
    }
    this.diagnosticsListeners.clear();
    this.stopRecordingListener?.();
    this.stopRecordingListener = null;
    this.applyDiagnosticsRecording(false);
    this.chatFileBridge.destroy();
    this.roomComms.destroy();
  }

  /** A coleta é controlada pelas Configurações, nunca pela montagem do painel. */
  private applyDiagnosticsRecording(recording: boolean) {
    if (recording) {
      this.timeline.setRecording(true);
      this.timeline.setViewerCountSilently(this.activeViewerCount());
      for (const monitor of this.monitors.values()) monitor.startRecording();
      return;
    }
    // Arquiva antes de limpar a linha do tempo para preservar os eventos da sessão.
    for (const monitor of this.monitors.values()) {
      if (monitor.isRecording) {
        const report = monitor.exportReport();
        void archiveDiagnosticReport(report, 'coleta-desativada', `active:${report.sessionId}:${report.connectionId}:${monitor.recordingArchiveId}`);
      }
      monitor.stopRecording();
    }
    this.timeline.setRecording(false);
  }

  /** Relatórios das conexões que ainda estão abertas neste dispositivo. */
  getActiveDiagnosticReports(): DiagnosticReport[] {
    const reports: DiagnosticReport[] = [];
    for (const monitor of this.monitors.values()) {
      if (monitor.isRecording && !monitor.isStopped) reports.push(monitor.exportReport());
    }
    return reports;
  }

  /**
   * Fecha uma janela de coleta de cada conexão ativa antes de montar o ZIP.
   * O checkpoint é persistido antes de iniciar o próximo segmento; cancelar ou
   * falhar na exportação não perde a janela que acabou de ser fechada.
   */
  async checkpointActiveDiagnosticsForExport(): Promise<void> {
    if (!isDiagnosticsRecording()) return;
    const active = [...this.monitors.values()].filter((monitor) => monitor.isRecording && !monitor.isStopped);
    for (const monitor of active) {
      const report = monitor.exportReport();
      const archiveId = `active:${report.sessionId}:${report.connectionId}:${monitor.recordingArchiveId}`;
      const savedId = await archiveDiagnosticReport(report, 'checkpoint', archiveId);
      if (!savedId) {
        throw new Error('Não foi possível guardar um dos registros ativos no armazenamento local. Nenhum registro foi descartado.');
      }
      monitor.startRecording();
    }
    this.timeline.setRecording(true);
    this.timeline.setViewerCountSilently(this.activeViewerCount());
  }

  // ── Handlers de sinalização ──

  private async handleSignalMessage(msg: ServerMessage) {
    switch (msg.type) {
      case 'stream-requested':
        this.liveViewerIds.add(msg.from);
        this.scheduleReplan();
        // Offer (Web ou nativa) só depois que o espectador pediu a live.
        if (this.nativeHost) break;
        this.previewWatchingPeers.add(msg.from);
        this.timeline.viewerRequested();
        await this.createOfferForViewer(msg.from, { forceRenew: true }, {
          transmissionId: msg.transmissionId ?? null,
          linkId: msg.linkId ?? null,
        });
        break;
      case 'room-created':
        this.relayTreeAllowed = msg.relayTree === true;
        break;
      case 'room-joined': {
        this.relayTreeAllowed = msg.relayTree === true;
        this.syncRoomPeers(msg.peers.map((peer) => peer.id));
        for (const peer of msg.peers) this.noteDesktopPeer(peer.id, peer.isDesktop === true);
        const remoteIds = msg.peers.map((peer) => peer.id).filter((id) => id && id !== this.myPeerId);
        // Voz e webcam da sala valem também no Desktop: a malha é a mesma do navegador.
        this.roomComms.seedPeerStates(msg.peers);
        void this.roomComms.onRoomJoined(remoteIds);
        if (this.localStream && !this.nativeHost) this.burstStreamPreview();
        break;
      }
      case 'peer-joined':
        this.departedPeers.delete(msg.peer.id);
        this.roomPeerIds.add(msg.peer.id);
        this.noteDesktopPeer(msg.peer.id, msg.peer.isDesktop === true);
        this.roomComms.seedPeerStates([msg.peer]);
        this.roomComms.onPeerJoined(msg.peer.id);
        if (this.localStream && !this.nativeHost) this.burstStreamPreview();
        break;
      case 'peer-comms-state':
        this.roomComms.onPeerCommsState(msg);
        break;
      case 'offer':
        // O swarm da watch party tem a própria conexão (lib/party/partySwarm.ts).
        if (msg.purpose === 'party-swarm') break;
        if (msg.purpose === 'native-relay') {
          const sharerId = ('sharerId' in msg && typeof msg.sharerId === 'string' && msg.sharerId) || msg.from;
          // Offer do relay para uma live que a pessoa já fechou.
          if (this.leftLives.has(sharerId)) break;
          if (msg.from === NATIVE_RELAY_LOCAL_VIEWER) {
            // Offer atrasada de um nó que o plano já desligou: não pode tomar a tela.
            if (!this.nativeRelaySharers.has(sharerId)) break;
            if (this.relayNodeStarting.delete(sharerId)) this.beginNodeHandover(sharerId);
            await this.handleOffer(msg.from, msg.sdp, {
              localRelayLoopback: true,
              streamPeerId: sharerId,
              sharerId,
            });
            break;
          }
          if (this.relaySignalTarget({ from: msg.from, sharerId }) === 'node') {
            await this.forwardNativeRelaySignal({ ...msg, sharerId } as ServerMessage & { type: string; sharerId: string });
            break;
          }
          await this.handleOffer(sharerId, msg.sdp, { relayParentId: msg.from, streamPeerId: sharerId, sharerId });
          break;
        }
        if (!msg.purpose && this.relaySignalTarget({ from: msg.from }) === 'node') {
          logSinal(
            'webrtc-js',
            readSinal(msg as { sinal?: number }),
            `offer do host → relay_node sharer=${msg.from}`,
          );
          await this.forwardNativeRelaySignal({
            ...msg,
            purpose: 'native-relay',
            sharerId: msg.from,
          } as ServerMessage & { type: string; sharerId: string });
          break;
        }
        if (msg.purpose === 'relay-fanout') {
          if (EXPERIMENTAL_RELAY_ENABLED && isNativeStreamDesktop()) await this.acceptRelayOffer(msg.from, msg.sdp);
          break;
        }
        if (msg.purpose === 'chat-file') {
          await this.chatFileBridge.acceptOffer(msg.from, msg.sdp);
          break;
        }
        if (msg.purpose === 'room-comms') {
          await this.roomComms.acceptOffer(msg.from, msg.sdp);
          break;
        }
        await this.handleOffer(msg.from, msg.sdp, {
          transmissionId: msg.transmissionId,
          linkId: msg.linkId,
        });
        break;
      case 'answer':
        // O swarm da watch party tem a própria conexão (lib/party/partySwarm.ts).
        if (msg.purpose === 'party-swarm') break;
        if (msg.purpose === 'native-relay' && nativeRelayEnabled()) {
          // O filho (`relay_node`) devolve a answer ao host. `forwardNativeRelaySignal`
          // só existe no nó intermediário; no host ela nunca chega ao str0m.
          if (this.nativeRelayNodeOwnsSignal(msg)) {
            await this.forwardNativeRelaySignal(msg);
            await this.handleAnswer(msg.from, msg.sdp, msg.linkId);
            break;
          }
          if (this.nativeHost) {
            await this.pushNativeHostSignal(msg);
            break;
          }
        }
        if (msg.purpose === 'relay-fanout') {
          if (EXPERIMENTAL_RELAY_ENABLED && isNativeStreamDesktop()) await this.acceptRelayAnswer(msg.from, msg.sdp);
          break;
        }
        if (msg.purpose === 'chat-file') {
          await this.chatFileBridge.acceptAnswer(msg.from, msg.sdp);
          break;
        }
        if (msg.purpose === 'room-comms') {
          await this.roomComms.acceptAnswer(msg.from, msg.sdp);
          break;
        }
        if (this.nativeHost) break;
        await this.handleAnswer(msg.from, msg.sdp, msg.linkId);
        break;
      case 'ice-candidate':
        // O swarm da watch party tem a própria conexão (lib/party/partySwarm.ts).
        if (msg.purpose === 'party-swarm') break;
        if (msg.purpose === 'native-relay') {
          if (msg.from === NATIVE_RELAY_LOCAL_VIEWER) {
            await this.handleIceCandidate(
              NATIVE_RELAY_LOCAL_VIEWER,
              msg.candidate,
              'receiver',
            );
            break;
          }
          if (this.nativeRelayNodeOwnsSignal(msg)) {
            if (relaySignalIsForMe(msg.to, this.myPeerId)) {
              await this.forwardNativeRelaySignal(msg);
            }
            await this.handleIceCandidate(
              msg.from,
              msg.candidate,
              msg.linkRole === 'relay' ? undefined : msg.linkRole,
            );
            break;
          }
          if (this.nativeHost) {
            await this.pushNativeHostSignal(msg);
            break;
          }
        }
        // Só a sinalização do vídeo (sem purpose) vai para o relay; voz e arquivo do chat não.
        if (!msg.purpose && this.relaySignalTarget({ from: msg.from }) === 'node') {
          await this.forwardNativeRelaySignal({
            ...msg,
            purpose: 'native-relay',
            sharerId: msg.from,
          } as ServerMessage & { type: string; sharerId: string });
          break;
        }
        if (msg.purpose === 'chat-file') {
          await this.chatFileBridge.addIce(msg.from, msg.candidate);
          break;
        }
        if (msg.purpose === 'room-comms') {
          await this.roomComms.addIce(msg.from, msg.candidate);
          break;
        }
        if (msg.linkRole === 'relay') {
          if (EXPERIMENTAL_RELAY_ENABLED && isNativeStreamDesktop()) await this.addRelayIce(msg.from, msg.candidate);
          break;
        }
        if (this.nativeHost && msg.linkRole !== 'receiver') break;
        await this.handleIceCandidate(msg.from, msg.candidate, msg.linkRole);
        break;
      case 'peer-telemetry': {
        if (!nativeRelayEnabled()) break;
        this.noteDesktopPeer(msg.from, msg.isDesktop);
        const known = this.relayAnnouncements.get(msg.from);
        const routeOf = (report?: { relayFailedLinks?: unknown; relayReadyLinks?: unknown; relayVideoSharerIds?: unknown; relayNodeSharerId?: unknown }) =>
          JSON.stringify([report?.relayFailedLinks ?? [], report?.relayReadyLinks ?? [], report?.relayVideoSharerIds ?? [], report?.relayNodeSharerId ?? '']);
        // Pai que falhou ou relay que ficou pronto muda a árvore: não espera o próximo ciclo.
        // Quem começou a transmitir deixa de repassar: a live dele e a repassada usariam o mesmo elo.
        const startedSharing = msg.isCurrentlyBroadcasting === true && known?.isCurrentlyBroadcasting !== true;
        if (this.liveViewerIds.has(msg.from) && (startedSharing || !known || routeOf(known) !== routeOf(msg))) this.scheduleReplan();
        this.relayAnnouncements.set(msg.from, {
          relayProtocol: msg.relayProtocol,
          relayOptOut: msg.relayOptOut === true,
          uploadKbps: msg.uploadKbps,
          cpuPercent: msg.cpuPercent,
          loopGapMs: msg.loopGapMs,
          activeChildren: msg.activeChildren,
          isDesktop: msg.isDesktop,
          isCurrentlyBroadcasting: msg.isCurrentlyBroadcasting === true,
          activeRelayedStreams: msg.activeRelayedStreams ?? 0,
          relayFailedLinks: Array.isArray(msg.relayFailedLinks) ? msg.relayFailedLinks : [],
          relayReadyLinks: Array.isArray(msg.relayReadyLinks) ? msg.relayReadyLinks : [],
          relayVideoSharerIds: Array.isArray(msg.relayVideoSharerIds) ? msg.relayVideoSharerIds : [],
          relayNodeSharerId: msg.relayNodeSharerId,
        });
        this.forwardRelayReadyToNativeHost(msg.from, msg.relayReadyLinks);
        break;
      }
      case 'relay-plan':
        if (msg.from === this.myPeerId) break;
        await this.handleRelayPlan(msg);
        break;
      case 'sharing-started':
        this.noteSharingStarted(msg.peerId);
        break;
      case 'sharing-stopped':
        // Aquele peer parou de enviar: fecha só o papel `receiver` dele.
        this.watchReporter.cancel(msg.peerId);
        this.endRelayOf(msg.peerId);
        this.closeLink('receiver', msg.peerId);
        this.onStreamEnd(msg.peerId);
        break;
      case 'stop-watching': {
        // Continua na sala, mas sem a live não pode ser relay nem filho de relay.
        const affectsTree = this.peerAffectsTree(msg.from);
        this.liveViewerIds.delete(msg.from);
        for (const token of [...this.relayReadyForwarded]) {
          if (token.startsWith(`${msg.from}|`) || token.endsWith(`|${msg.from}`)) this.relayReadyForwarded.delete(token);
        }
        this.replanAfterPeerLeft(msg.from, affectsTree);
        break;
      }
      case 'peer-left': {
        const affectsTree = this.peerAffectsTree(msg.peerId);
        this.liveViewerIds.delete(msg.peerId);
        this.leftLives.delete(msg.peerId);
        this.departedPeers.add(msg.peerId);
        this.measuredPaths.delete(msg.peerId);
        this.roomPeerIds.delete(msg.peerId);
        this.previewWatchingPeers.delete(msg.peerId);
        this.forgetDesktopPeer(msg.peerId);
        this.stopRelayPump(msg.peerId);
        this.forgetRelaySwitch(msg.peerId);
        this.relayReadySharers.delete(msg.peerId);
        this.clearRelayPathDeadline(msg.peerId);
        // O pai do relay saiu: volta ao direto sem esperar o prazo.
        for (const [sharerId, parentId] of [...this.pendingRelaySwitch, ...this.relayActiveParent]) {
          if (parentId === msg.peerId) this.failRelayPath(sharerId, parentId, 'saiu');
        }
        for (const token of [...this.relayReadyForwarded]) {
          if (token.startsWith(`${msg.peerId}|`) || token.endsWith(`|${msg.peerId}`)) this.relayReadyForwarded.delete(token);
        }
        for (const sharerId of [...this.nativeRelaySharers]) {
          if (sharerId !== msg.peerId) this.failRelayNodeParent(sharerId, msg.peerId, 'saiu');
        }
        this.endRelayOf(msg.peerId);
        // O peer saiu: fecha só a live que eu assistia (papel `receiver`).
        // O papel `sender` — a minha transmissão para ele — NÃO é derrubado
        // aqui: derrubá-lo derrubaria o meu compartilhamento. A própria
        // conexão morre junto com o peer e se fecha pelo `connectionState`.
        this.watchReporter.cancel(msg.peerId);
        this.closeLink('receiver', msg.peerId);
        this.onStreamEnd(msg.peerId);
        this.chatFileBridge.closePeer(msg.peerId);
        this.roomComms.onPeerLeft(msg.peerId);
        this.replanAfterPeerLeft(msg.peerId, affectsTree);
        if (this.localStream && !this.nativeHost) this.burstStreamPreview();
        break;
      }
    }
  }

  /**
   * SHARER: criar PeerConnection + offer para um viewer.
   * O bitrate de vídeo continua só no setParameters. O único ajuste de SDP é o Opus estéreo.
   */
  private async readyIceConfig(): Promise<RTCConfiguration> {
    // Sem cache local: ensureIceServers já guarda o TURN por 6 h e tenta de novo após falha.
    const servers = await ensureIceServers();
    return peerRtcConfiguration(servers);
  }

  private async withPeerTurn(
    turnMap: Map<string, Promise<void>>,
    peerId: string,
    work: () => Promise<void>,
  ): Promise<void> {
    const prior = turnMap.get(peerId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = prior.then(() => gate);
    turnMap.set(peerId, chained);
    await prior;
    try {
      await work();
    } finally {
      release();
      if (turnMap.get(peerId) === chained) turnMap.delete(peerId);
    }
  }

  private async createOfferForViewer(
    viewerId: string,
    options?: { forceRenew?: boolean },
    identity?: { transmissionId?: string | null; linkId?: string | null },
  ) {
    await this.withPeerTurn(this.senderOfferTurn, viewerId, async () => {
      await this.createOfferForViewerBody(viewerId, options, identity);
    });
  }

  private async createOfferForViewerBody(
    viewerId: string,
    options?: { forceRenew?: boolean },
    identity?: { transmissionId?: string | null; linkId?: string | null },
  ) {
    if (!this.localStream) return;

    const key = linkKey('sender', viewerId);
    const existing = this.connections.get(key);
    if (options?.forceRenew && existing) {
      this.closeLink('sender', viewerId);
    }
    const renewed = this.connections.get(key);
    if (
      !options?.forceRenew
      && renewed
      && renewed.localDescription?.type === 'offer'
      && renewed.signalingState !== 'closed'
      && renewed.connectionState !== 'closed'
    ) {
      this.signal.send({
        type: 'offer',
        to: viewerId,
        sdp: renewed.localDescription,
        linkId: identity?.linkId ?? undefined,
        transmissionId: identity?.transmissionId ?? undefined,
      });
      return;
    }

    const ice = await this.readyIceConfig();
    const pc = this.createPeerConnection(viewerId, 'sender', ice, undefined, identity);
    if (EXPERIMENTAL_RELAY_ENABLED && isNativeStreamDesktop()) this.openRelayChannel(pc, viewerId);

    // Clona a video track para cada PC para que cada encoder opere de forma
    // independente. Sem o clone, Chrome compartilha o encoder interno e quando
    // um PC reduz a resolução, a source track dos outros PCs também é afetada.
    // Áudio não precisa de clone — compartilhar a mesma track é seguro.
    const tracks = this.localStream.getTracks();
    let audioSenders = 0;
    for (const track of tracks) {
      try {
        const trackToAdd = track.kind === 'video' ? track.clone() : track;
        if (track.kind === 'video' && trackToAdd.contentHint !== track.contentHint) {
          trackToAdd.contentHint = track.contentHint;
        }
        pc.addTrack(trackToAdd, this.localStream);
        if (track.kind === 'audio') audioSenders += 1;
      } catch (err) {
        console.warn(`[WebRTC] addTrack de ${track.kind} falhou:`, err);
      }
    }
    reserveAudioSender(pc, this.localStream);
    const attached = pc.getSenders().some((sender) => sender.track?.kind === 'audio');
    this.audioLink.set(key, { senderAttached: attached, negotiated: null, direction: null });
    if (audioSenders > 0 && attached) {
      this.monitors.get(key)?.recordEvent({
        category: 'ÁUDIO',
        severity: 'info',
        message: 'Track de áudio adicionada ao sender.',
        data: { tracks: audioSenders },
      });
    }

    // VP9 na frente; H.264 fica logo atrás para Safari/iOS.
    this.preferVideoCodecs(pc);

    const offer = await pc.createOffer(options?.forceRenew ? { iceRestart: true } : undefined);
    const mungedOffer = new RTCSessionDescription({
      type: offer.type,
      sdp: configureOpusSenderSdp(offer.sdp || '', this.audioCapture.format?.settings.channelCount),
    });
    await pc.setLocalDescription(mungedOffer);

    this.signal.send({
      type: 'offer',
      to: viewerId,
      sdp: pc.localDescription!,
      linkId: identity?.linkId ?? undefined,
      transmissionId: identity?.transmissionId ?? undefined,
    });
    this.timeline.offerSent(this.monitors.get(key)?.connectionId ?? null);
  }

  private async configureAudioSenders(pc: RTCPeerConnection) {
    const audioSenders = pc.getSenders().filter((sender) => sender.track?.kind === 'audio');
    for (const sender of audioSenders) {
      try {
        const appliedMaxBitrate = await configureAudioSenderParameters(sender);
        if (appliedMaxBitrate !== 192_000) {
          console.warn('[WebRTC] O navegador não confirmou o teto de 192 kbps para o sender de áudio:', appliedMaxBitrate);
        }
      } catch (error) {
        console.warn('[WebRTC] Falha ao configurar teto do sender de áudio:', error);
      }
    }
  }

  private preferVideoCodecs(pc: RTCPeerConnection) {
    try {
      const codecs = RTCRtpReceiver.getCapabilities('video')?.codecs ?? [];
      if (codecs.length === 0) return;
      const ordered = orderVideoCodecs(codecs);
      const transceivers = pc.getTransceivers();
      for (const t of transceivers) {
        if (t.sender?.track?.kind === 'video' || t.receiver?.track?.kind === 'video') {
          t.setCodecPreferences(ordered);
        }
      }
    } catch {
      // setCodecPreferences não suportado
    }
  }

  /**
   * Configura sender DEPOIS da negociação SDP completar.
   * Aplica bitrate inicial, framerate, e degradationPreference.
   * Inicia o Adaptive Bitrate Controller para ajustar dinamicamente.
   */
  private async configureVideoSender(pc: RTCPeerConnection, key: string) {
    const videoSender = pc.getSenders().find(s => s.track?.kind === 'video');
    if (!videoSender) {
      console.warn('[WebRTC] configureVideoSender: nenhum sender de vídeo encontrado');
      return;
    }

    const connectionId = this.monitors.get(key)?.connectionId ?? null;
    let beforeEncoder = readEncoderEncoding(null);
    let encoderApplied = false;
    try {
      const params = videoSender.getParameters();
      beforeEncoder = readEncoderEncoding(params);

      if (!params.encodings || params.encodings.length === 0) {
        params.encodings = [{}];
      }

      const maxBitrate = this.uplinkCap(parseLinkKey(key)?.peerId ?? '');
      const scale = this.currentScaleDown();
      writeEncodingBitrate(params.encodings[0], maxBitrate);
      params.encodings[0].maxFramerate = this.currentConfig.frameRate;
      // Só a altura acima do preset reduz. Ultrawide na altura do alvo fica em 1.
      params.encodings[0].scaleResolutionDownBy = scale;

      // @ts-ignore - degradationPreference exists but TypeScript doesn't know about it
      params.degradationPreference = VIDEO_DEGRADATION_PREFERENCE;

      await videoSender.setParameters(params);

      console.log(`[WebRTC] ✅ Sender configurado: maxBitrate=${(maxBitrate / 1_000_000).toFixed(1)}Mbps, minBitrate=${(senderMinBitrate(maxBitrate) / 1_000_000).toFixed(1)}Mbps, maxFps=${this.currentConfig.frameRate}, scale=${scale}, degradation=${VIDEO_DEGRADATION_PREFERENCE}`);

      // Verify params were applied
      const check = videoSender.getParameters();
      const afterEncoder = readEncoderEncoding(check);
      if (connectionId) {
        this.encoderProbes.set(connectionId, { connectionId, before: beforeEncoder, after: afterEncoder });
        encoderApplied = true;
      }
      console.info('[WebRTC] Encoder', connectionId, { before: beforeEncoder, after: afterEncoder });
      console.log('[WebRTC] Params verificados:', JSON.stringify({
        maxBitrate: check.encodings?.[0]?.maxBitrate,
        maxFramerate: check.encodings?.[0]?.maxFramerate,
        // @ts-ignore
        degradationPreference: check.degradationPreference,
        scaleResolutionDownBy: check.encodings?.[0]?.scaleResolutionDownBy,
      }));

      this.restartAbr(pc, key, maxBitrate);

    } catch (e) {
      if (connectionId && !encoderApplied) {
        this.encoderProbes.set(connectionId, { connectionId, before: beforeEncoder, after: null });
      }
      console.warn('[WebRTC] Não foi possível configurar sender de vídeo:', e);
    }
  }

  /**
   * Recria o ABR de uma conexão de papel `sender` com um teto de bitrate novo.
   * O padrão é o mesmo já usado em configureVideoSender: o controlador anterior
   * é parado, o novo é registrado e o monitor volta a empurrar amostras.
   */
  private restartAbr(pc: RTCPeerConnection, key: string, maxBitrate: number) {
    const existingAbr = this.abrControllers.get(key);
    const startedAt = existingAbr?.startedAtMs() ?? null;
    if (existingAbr) existingAbr.stop();

    const monitor = this.monitors.get(key);
    const abr = new AdaptiveBitrateController({
      applyMaxBitrate: (bitrate) => this.applySenderBitrate(pc, bitrate),
    }, this.currentConfig.frameRate, maxBitrate, (change) => {
      const mbps = (value: number) => (value / 1_000_000).toFixed(1);
      console.info(`[ABR] ${change.action === 'decrease' ? 'reduziu' : 'aumentou'} bitrate: ${mbps(change.from)}→${mbps(change.to)} Mbps (fps ${change.fps ?? 'n/d'})`);
      monitor?.recordEvent({
        category: 'ABR',
        severity: change.action === 'decrease' ? 'atenção' : 'info',
        message: change.action === 'decrease' ? 'ABR reduziu o bitrate.' : 'ABR aumentou o bitrate.',
        data: { de: change.from, para: change.to, fps: change.fps },
      });
    }, startedAt);
    this.abrControllers.set(key, abr);
    monitor?.setSampleListener((sample) => abr.onSample(sample));
  }

  /**
   * A faixa que o `<video>` precisa é a que o receptor está usando agora.
   * No navegador, quando o `ontrack` trouxe um `MediaStream` com a faixa, ele
   * é a fonte. No Desktop (WebView2) o stream remoto não pinta a live recebida
   * pelo relay: montamos um MediaStream local com essa faixa.
   */
  private publishReceiverVideo(peerId: string, key: string, track: MediaStreamTrack, carried?: MediaStream) {
    if (this.holdRelayVideo(peerId, key, track, carried)) return;
    if (this.holdDirectVideo(peerId, key, track, carried)) return;
    const desktop = isNativeStreamDesktop();
    const carriedHasTrack = carried != null
      && carried.getTracks().length > 0
      && carried.getTracks().some((item) => item.id === track.id);
    const pc = this.connections.get(key);
    if (carried && carriedHasTrack && playerStreamChoice(desktop, carriedHasTrack, track.muted) === 'event') {
      this.syntheticStreams.delete(key);
      this.realStreams.set(key, carried);
      this.notifiedPeers.add(peerId);
      console.log(`[WebRTC] vídeo de ${peerId}: ${track.readyState}${track.muted ? ' mudo' : ''}`);
      this.onStream({ peerId, nickname: '', stream: carried });
      this.emitReceiverStreamListeners(peerId);
      this.noteRelayPathPublished(peerId, key);
      if (pc) this.armReceiverStallGuard(key, pc, track);
      return;
    }
    const stream = this.syntheticStreams.get(key) ?? new MediaStream();
    this.syntheticStreams.set(key, stream);
    this.realStreams.delete(key);
    try {
      for (const old of stream.getVideoTracks()) {
        if (old.id !== track.id) stream.removeTrack(old);
      }
      if (!stream.getTracks().some((item) => item.id === track.id)) stream.addTrack(track);
      for (const audio of carried?.getAudioTracks() ?? []) {
        if (!stream.getTracks().some((item) => item.id === audio.id)) stream.addTrack(audio);
      }
      if (desktop && pc) {
        for (const receiver of pc.getReceivers()) {
          const audio = receiver.track;
          if (audio?.kind !== 'audio' || audio.readyState === 'ended') continue;
          if (!stream.getTracks().some((item) => item.id === audio.id)) {
            try {
              stream.addTrack(audio);
            } catch {
              // a faixa remota não entrou neste MediaStream local
            }
          }
        }
      }
    } catch {
      if (carried && carried !== stream) {
        this.onStream({ peerId, nickname: '', stream: carried });
        this.emitReceiverStreamListeners(peerId);
        this.noteRelayPathPublished(peerId, key);
      }
      return;
    }
    this.notifiedPeers.add(peerId);
    console.log(`[WebRTC] vídeo de ${peerId}: ${track.readyState}${track.muted ? ' mudo' : ''}`);
    this.onStream({ peerId, nickname: '', stream });
    this.emitReceiverStreamListeners(peerId);
    this.noteRelayPathPublished(peerId, key);
    if (pc) this.armReceiverStallGuard(key, pc, track);
  }

  /**
   * Troca sem corte: enquanto o direto entrega, o vídeo do pai não vai para a
   * tela. Ele só assume quando entrega quadros (`completeRelaySwitch`).
   */
  private holdRelayVideo(peerId: string, key: string, track: MediaStreamTrack, carried?: MediaStream): boolean {
    const parentId = this.pendingRelaySwitch.get(peerId);
    if (!parentId || key !== linkKey('receiver', parentId)) return false;
    // Segura mesmo com o direto oscilando: o pai só vai para a tela quando entrega.
    this.heldRelayVideo.set(peerId, { key, track, carried });
    this.probeRelayVideo(peerId, track);
    return true;
  }

  /**
   * O nó relay deste app abriu. O que está na tela continua até o nó entregar
   * `RELAY_VALID_FRAMES` quadros; não há prazo que feche o direto antes disso.
   */
  private beginNodeHandover(sharerId: string) {
    const pendingParent = this.pendingRelaySwitch.get(sharerId);
    if (pendingParent && pendingParent !== NATIVE_RELAY_LOCAL_VIEWER) this.closeLink('receiver', pendingParent);
    this.pendingRelaySwitch.delete(sharerId);
    this.dropHeldRelay(sharerId);
    if (this.relaySourceHealthy(sharerId) || this.directIsOpening(sharerId)) {
      this.pendingRelaySwitch.set(sharerId, NATIVE_RELAY_LOCAL_VIEWER);
    }
  }

  private dropHeldRelay(sharerId: string) {
    this.heldRelayVideo.delete(sharerId);
    this.dropRelayProbe(sharerId);
  }

  private dropRelayProbe(sharerId: string) {
    const probe = this.relayProbes.get(sharerId);
    if (!probe) return;
    this.relayProbes.delete(sharerId);
    probe.srcObject = null;
  }

  /** Sem um `<video>` o navegador pode não decodificar, e os quadros válidos nunca contariam. */
  private probeRelayVideo(sharerId: string, track: MediaStreamTrack) {
    if (typeof document === 'undefined') return;
    const probe = this.relayProbes.get(sharerId) ?? document.createElement('video');
    probe.muted = true;
    probe.playsInline = true;
    probe.srcObject = new MediaStream([track]);
    this.relayProbes.set(sharerId, probe);
    void probe.play().catch(() => {});
  }

  private relaySignalTarget(msg: { from: string; sharerId?: string }): 'node' | 'screen' {
    // Esta live já chega de um pai direto na tela (o nó da máquina era de outra live).
    if (msg.sharerId && !this.nativeRelaySharers.has(msg.sharerId)
      && [this.pendingRelaySwitch.get(msg.sharerId), this.relayActiveParent.get(msg.sharerId)].includes(msg.from)) {
      return 'screen';
    }
    return relaySignalTarget({ desktop: isNativeStreamDesktop(), nodes: this.nativeRelayConfig }, msg);
  }

  /** Mede os quadros dos elos de relay e decide troca, "pronto", queda e socorro direto. */
  private async watchRelayPaths() {
    const lives = new Set([...this.pendingRelaySwitch.keys(), ...this.relayActiveParent.keys(), ...this.nativeRelaySharers]);
    const keys = new Set<string>();
    for (const sharerId of lives) {
      for (const parentId of this.relayParentsOnScreen(sharerId)) keys.add(linkKey('receiver', parentId));
    }
    for (const key of [...this.relayWatches.keys()]) if (!keys.has(key)) this.relayWatches.delete(key);
    await Promise.all([...keys].map((key) => this.measureRelayLink(key)));
    const showing = new Set([...lives].filter((sharerId) =>
      this.relayParentsOnScreen(sharerId).some((parentId) => this.relayFramesFlow(linkKey('receiver', parentId)))));
    const changed = showing.size !== this.relayVideoSharers.size
      || [...showing].some((sharerId) => !this.relayVideoSharers.has(sharerId));
    this.relayVideoSharers = showing;
    if (changed) void this.refreshRelayPlan();
    const now = Date.now();
    for (const sharerId of lives) {
      const pending = this.pendingRelaySwitch.get(sharerId);
      if (pending) this.completeRelaySwitch(sharerId, pending);
      const active = this.relayActiveParent.get(sharerId);
      if (active) this.announceRelayReady(sharerId, active);
      if (this.nativeRelaySharers.has(sharerId)) this.announceNodeReady(sharerId);
      // O nó tem o watchdog dele (Rust), que vale até com a janela escondida.
      for (const parentId of this.relayParentsOnScreen(sharerId)) {
        const watched = this.relayWatches.get(linkKey('receiver', parentId));
        if (parentId === NATIVE_RELAY_LOCAL_VIEWER || !watched || !relayIsSilent(watched.watch, now, this.screenCovered(sharerId, parentId))) continue;
        this.failRelayPath(sharerId, parentId, 'mudo');
      }
      this.rescueIfDark(sharerId, now);
    }
  }

  /** Elos de relay desta live que podem estar na tela ou em prova. */
  private relayParentsOnScreen(sharerId: string): string[] {
    const parents = new Set<string>();
    if (this.nativeRelaySharers.has(sharerId)) parents.add(NATIVE_RELAY_LOCAL_VIEWER);
    for (const parentId of [this.pendingRelaySwitch.get(sharerId), this.relayActiveParent.get(sharerId)]) {
      if (parentId) parents.add(parentId);
    }
    return [...parents];
  }

  private async measureRelayLink(key: string) {
    const pc = this.connections.get(key);
    if (!pc) return;
    let received = 0;
    let decoded = 0;
    let bytes = 0;
    try {
      (await pc.getStats()).forEach((stat) => {
        const item = stat as { type: string; kind?: string; framesReceived?: number; framesDecoded?: number; bytesReceived?: number };
        if (item.type === 'inbound-rtp' && item.kind === 'video') {
          received += item.framesReceived ?? 0;
          decoded += item.framesDecoded ?? 0;
        } else if (item.type === 'transport') {
          bytes += item.bytesReceived ?? 0;
        }
      });
    } catch {
      return;
    }
    if (this.connections.get(key) !== pc) return;
    const at = Date.now();
    const known = this.relayWatches.get(key);
    const last = known?.pc === pc ? known : { pc, watch: openRelayWatch(at), received: 0, decoded: 0 };
    // Janela escondida pode não decodificar: aí vale o quadro inteiro recebido. Soma o que
    // andou desde a última medida, porque os dois contadores têm valores diferentes.
    const visible = typeof document === 'undefined' || document.visibilityState === 'visible';
    const step = Math.max(0, visible ? decoded - last.decoded : received - last.received);
    this.relayWatches.set(key, {
      pc,
      watch: stepRelayWatch(last.watch, { at, frames: last.watch.frames + step, bytes }),
      received,
      decoded,
    });
  }

  private relayFramesFlow(key: string): boolean {
    const watched = this.relayWatches.get(key);
    return !!watched && watched.watch.frames > 0 && Date.now() - watched.watch.framesAt < 1_500;
  }

  /** Recomeça a prova dos `RELAY_VALID_FRAMES` a partir do quadro atual. */
  private restartRelayProof(key: string) {
    const watched = this.relayWatches.get(key);
    if (watched) watched.watch = openRelayWatch(Date.now(), watched.watch.frames);
  }

  /** O nó já entrega pelo pai do plano: quem transmite pode soltar o envio direto. */
  private announceNodeReady(sharerId: string) {
    const parentId = relayNodeParent(this.nativeRelayConfig.get(sharerId));
    if (!parentId || this.relayReadySharers.has(sharerId) || this.pendingRelaySwitch.has(sharerId)) return;
    if (this.relayNodeActiveParent.get(sharerId) !== parentId) return;
    const watched = this.relayWatches.get(linkKey('receiver', NATIVE_RELAY_LOCAL_VIEWER));
    if (!hasValidFrames(watched?.watch) || !this.relayFramesFlow(linkKey('receiver', NATIVE_RELAY_LOCAL_VIEWER))) return;
    this.relayReadySharers.set(sharerId, parentId);
    console.log(`[WebRTC] nó relay de ${sharerId} entregando por ${parentId}`);
    void this.refreshRelayPlan();
  }

  /** Avisos do nó relay desta máquina (`relay_node.rs`) sobre o pai dele. */
  ingestRelayNodeEvent(message: Record<string, unknown>) {
    const sharerId = typeof message.sharerId === 'string' ? message.sharerId : '';
    const parentId = typeof message.parentId === 'string' ? message.parentId : '';
    if (!sharerId || !parentId || !this.nativeRelaySharers.has(sharerId)) return;
    if (message.type === 'relay-parent-active') {
      this.relayNodeActiveParent.set(sharerId, parentId);
      this.relayRescueAt.delete(sharerId);
    } else if (message.type === 'relay-parent-silent') {
      this.failRelayNodeParent(sharerId, parentId, 'mudo', Number(message.silentMs) || 0);
    }
  }

  /**
   * O pai do nó parou. O nó continua com os filhos dele: só o pai muda, no próximo plano.
   * Se a árvore demorar, o direto abre para a tela não ficar parada.
   */
  private failRelayNodeParent(sharerId: string, parentId: string, reason: 'mudo' | 'saiu', silentMs = 0) {
    if (relayNodeParent(this.nativeRelayConfig.get(sharerId)) !== parentId) return;
    // Pai que ainda não começou, com imagem na tela por outro caminho: o nó avisa de novo.
    if (reason === 'mudo' && this.relayNodeActiveParent.get(sharerId) !== parentId
      && silentMs < relayStartLimit(this.screenCovered(sharerId, parentId))) return;
    const now = Date.now();
    this.relayReadySharers.delete(sharerId);
    if (parentId === sharerId) {
      if (now - (this.relayHostAskedAt.get(sharerId) ?? -Infinity) < RELAY_HOST_RETRY_MS) return;
      this.relayHostAskedAt.set(sharerId, now);
      this.requestStream(sharerId);
      return;
    }
    if (this.relayRescueAt.has(sharerId)) return;
    if (this.relayCooldowns.active(sharerId, parentId, now)) {
      // Já avisado e nenhum plano novo chegou: insiste no direto.
      this.relayRescueAt.set(sharerId, now + RELAY_HOST_RETRY_MS);
      return;
    }
    if (reason !== 'saiu') this.relayCooldowns.add(sharerId, parentId, now);
    console.log(`[WebRTC] pai ${parentId} do nó relay de ${sharerId} ${reason === 'saiu' ? 'saiu' : `parou há ${silentMs} ms`}: pedindo outro`);
    this.relayRescueAt.set(sharerId, now + RELAY_RESCUE_MS);
    void this.refreshRelayPlan();
  }

  private rescueIfDark(sharerId: string, now: number) {
    const at = this.relayRescueAt.get(sharerId);
    if (at === undefined || now < at) return;
    this.relayRescueAt.delete(sharerId);
    if (this.relayFramesFlow(linkKey('receiver', NATIVE_RELAY_LOCAL_VIEWER))) return;
    if (this.connections.get(linkKey('receiver', sharerId))?.connectionState === 'connected') return;
    console.log(`[WebRTC] ${sharerId} sem imagem pela árvore: pedindo o direto`);
    this.requestStream(sharerId);
  }

  /** O direto de socorro vai para a tela; o nó volta a assumir quando provar que entrega. */
  private demoteStalledNode(sharerId: string) {
    const key = linkKey('receiver', NATIVE_RELAY_LOCAL_VIEWER);
    const track = this.connections.get(key)?.getReceivers()
      .find((receiver) => receiver.track?.kind === 'video')?.track;
    this.pendingRelaySwitch.set(sharerId, NATIVE_RELAY_LOCAL_VIEWER);
    this.relayReadySharers.delete(sharerId);
    this.restartRelayProof(key);
    if (track) this.holdRelayVideo(sharerId, key, track, this.realStreams.get(key));
  }

  /** A live acabou (ou quem transmite saiu): nada do relay dela pode sobrar. */
  private endRelayOf(sharerId: string) {
    this.forgetRelaySwitch(sharerId);
    this.relayReadySharers.delete(sharerId);
    this.relayCooldowns.clear(sharerId);
    this.clearRelayPathDeadline(sharerId);
    if (!this.nativeRelaySharers.has(sharerId)) return;
    this.closeLink('receiver', NATIVE_RELAY_LOCAL_VIEWER);
    void this.dropNativeRelayNode(sharerId);
  }

  private completeRelaySwitch(sharerId: string, parentId: string) {
    if (this.pendingRelaySwitch.get(sharerId) !== parentId) return;
    if (!this.relayPathDelivering(sharerId, parentId)) return;
    const held = this.heldRelayVideo.get(sharerId);
    if (!held || !hasValidFrames(this.relayWatches.get(held.key)?.watch) || !this.relayFramesFlow(held.key)) return;
    console.log(`[WebRTC] relay de ${sharerId} via ${parentId} entregando: trocando sem corte`);
    this.pendingRelaySwitch.delete(sharerId);
    this.dropHeldRelay(sharerId);
    this.clearRelayPathDeadline(sharerId);
    // Fechar o direto apaga o estado de exibição desta live: os ouvintes do
    // player continuam, e o vídeo do pai entra logo em seguida.
    const listeners = this.receiverStreamListeners.get(sharerId);
    const previousParent = this.relayActiveParent.get(sharerId);
    if (this.connections.has(linkKey('receiver', sharerId))) this.closeLink('receiver', sharerId);
    if (previousParent && previousParent !== parentId) this.closeLink('receiver', previousParent);
    if (listeners) this.receiverStreamListeners.set(sharerId, listeners);
    if (parentId === NATIVE_RELAY_LOCAL_VIEWER) {
      this.relayActiveParent.delete(sharerId);
      this.relayReadySharers.delete(sharerId);
    }
    this.publishReceiverVideo(sharerId, held.key, held.track, held.carried);
  }

  /** Volta ao direto sem corte: o direto só vai à tela com quadros chegando. */
  private holdDirectVideo(peerId: string, key: string, track: MediaStreamTrack, carried?: MediaStream): boolean {
    if (!this.directReturn.has(peerId) || key !== linkKey('receiver', peerId)) return false;
    this.heldDirectVideo.set(peerId, { key, track, carried });
    track.addEventListener('unmute', () => this.completeDirectReturn(peerId), { once: true });
    this.completeDirectReturn(peerId);
    return true;
  }

  private completeDirectReturn(sharerId: string) {
    const parentId = this.directReturn.get(sharerId);
    const held = this.heldDirectVideo.get(sharerId);
    if (!parentId || !held || held.track.muted || held.track.readyState !== 'live') return;
    if (this.connections.get(held.key)?.connectionState !== 'connected') return;
    console.log(`[WebRTC] direto de ${sharerId} entregando: largando o relay ${parentId} sem corte`);
    this.forgetRelaySwitch(sharerId);
    this.closeLink('receiver', parentId);
    this.publishReceiverVideo(sharerId, held.key, held.track, held.carried);
  }

  /** Vídeo exibido veio do pai do relay: anuncia "pronto" na telemetria. */
  private noteRelayPathPublished(peerId: string, key: string) {
    const linkPeerId = parseLinkKey(key)?.peerId;
    if (!linkPeerId || linkPeerId === peerId || linkPeerId === NATIVE_RELAY_LOCAL_VIEWER) return;
    this.relayActiveParent.set(peerId, linkPeerId);
    this.announceRelayReady(peerId, linkPeerId);
  }

  /** "Pronto" faz o host cortar o direto, então só sai com os quadros válidos já contados. */
  private announceRelayReady(sharerId: string, parentId: string) {
    if (this.relayActiveParent.get(sharerId) !== parentId || this.relayReadySharers.has(sharerId)) return;
    const watched = this.relayWatches.get(linkKey('receiver', parentId));
    if (!this.relayPathDelivering(sharerId, parentId) || !hasValidFrames(watched?.watch)) return;
    this.relayReadySharers.set(sharerId, parentId);
    console.log(`[WebRTC] relay de ${sharerId} via ${parentId} entregando: em uso`);
    void this.refreshRelayPlan();
  }

  private directIsOpening(sharerId: string): boolean {
    const state = this.connections.get(linkKey('receiver', sharerId))?.connectionState;
    return state === 'new' || state === 'connecting';
  }

  /**
   * O direto chegou com o pai do relay já ligado, mas ainda sem quadros: o direto vai
   * para a tela e o pai volta a esperar a vez dele.
   */
  private demoteSilentRelay(sharerId: string) {
    const parentId = this.relayActiveParent.get(sharerId);
    if (!parentId) return;
    const key = linkKey('receiver', parentId);
    const track = this.connections.get(key)?.getReceivers()
      .find((receiver) => receiver.track?.kind === 'video')?.track;
    this.relayActiveParent.delete(sharerId);
    this.pendingRelaySwitch.set(sharerId, parentId);
    if (track) this.holdRelayVideo(sharerId, key, track, this.realStreams.get(key));
  }

  /** O que está na tela ainda entrega: o direto ou o pai do relay já em uso. */
  private relaySourceHealthy(sharerId: string): boolean {
    const active = this.relayActiveParent.get(sharerId);
    const keys = [linkKey('receiver', sharerId), ...(active ? [linkKey('receiver', active)] : [])];
    return keys.some((key) => this.connections.get(key)?.connectionState === 'connected');
  }

  /** Há imagem na tela por um caminho que não é este pai: ele pode demorar para começar. */
  private screenCovered(sharerId: string, parentId: string): boolean {
    if (parentId !== sharerId && this.connections.get(linkKey('receiver', sharerId))?.connectionState === 'connected') return true;
    // O nó segue entregando pelo pai anterior até o novo assumir.
    if (this.nativeRelaySharers.has(sharerId)) return this.relayFramesFlow(linkKey('receiver', NATIVE_RELAY_LOCAL_VIEWER));
    const active = this.relayActiveParent.get(sharerId);
    return !!active && active !== parentId && this.relayFramesFlow(linkKey('receiver', active));
  }

  /** Elo com um pai de relay caiu: volta ao direto em vez de deixar o vídeo congelado. */
  private relayParentLost(parentId: string): boolean {
    if (parentId === NATIVE_RELAY_LOCAL_VIEWER && this.nativeRelaySharers.size > 0) {
      this.leaveOwnRelayNode();
      return true;
    }
    const sharerId = sharerOfRelayParent(parentId, this.pendingRelaySwitch, this.relayActiveParent);
    if (!sharerId) return false;
    this.failRelayPath(sharerId, parentId, 'caiu');
    return true;
  }

  /** Volta a exibir o vídeo do elo direto que continuou aberto. */
  private republishDirect(sharerId: string): boolean {
    const key = linkKey('receiver', sharerId);
    const pc = this.connections.get(key);
    if (pc?.connectionState !== 'connected') return false;
    const track = pc.getReceivers().find((receiver) => receiver.track?.kind === 'video')?.track;
    if (!track || track.readyState !== 'live') return false;
    this.publishReceiverVideo(sharerId, key, track, this.realStreams.get(key));
    return true;
  }

  private forgetRelaySwitch(sharerId: string) {
    this.pendingRelaySwitch.delete(sharerId);
    this.dropHeldRelay(sharerId);
    this.relayRescueAt.delete(sharerId);
    this.relayActiveParent.delete(sharerId);
    this.directReturn.delete(sharerId);
    this.heldDirectVideo.delete(sharerId);
  }

  private relayPathTelemetry(): Pick<PeerTelemetryReport, 'relayFailedLinks' | 'relayReadyLinks' | 'relayVideoSharerIds' | 'relayNodeSharerId' | 'relayProtocol' | 'relayOptOut'> {
    const failed = this.relayCooldowns.links(Date.now());
    return {
      relayProtocol: RELAY_PROTOCOL,
      ...(relayShareEnabled() ? {} : { relayOptOut: true }),
      ...(failed.length > 0 ? { relayFailedLinks: failed } : {}),
      ...(this.relayVideoSharers.size > 0 ? { relayVideoSharerIds: [...this.relayVideoSharers] } : {}),
      ...(this.nativeRelaySharers.size > 0 ? { relayNodeSharerId: [...this.nativeRelaySharers][0] } : {}),
      ...(this.relayReadySharers.size > 0 ? {
        relayReadyLinks: [...this.relayReadySharers].map(([sharerId, parentId]) => ({ sharerId, parentId })),
      } : {}),
    };
  }

  private clearReceiverStallGuard(key: string) {
    const timer = this.receiverStallTimers.get(key);
    if (timer !== undefined) window.clearTimeout(timer);
    this.receiverStallTimers.delete(key);
  }

  private announceReceiverPathBlocked(key: string) {
    if (this.receiverStallAnnounced.has(key)) return;
    const parsed = parseLinkKey(key);
    if (parsed?.role === 'receiver' && this.awaitingRelayParentOffer.has(parsed.peerId)) return;
    this.receiverStallAnnounced.add(key);
    window.dispatchEvent(new CustomEvent('telinha-viewer-error', { detail: P2P_ROUTE_BLOCKED_MESSAGE }));
    window.dispatchEvent(new CustomEvent('telinha-p2p-blocked'));
  }

  private armReceiverStallGuard(key: string, pc: RTCPeerConnection, track: MediaStreamTrack) {
    if (isNativeStreamDesktop()) return;
    this.clearReceiverStallGuard(key);
    const disarm = () => {
      this.clearReceiverStallGuard(key);
      track.removeEventListener('unmute', release);
      pc.removeEventListener('iceconnectionstatechange', onIce);
    };
    const release = () => {
      const ice = pc.iceConnectionState;
      if (!track.muted && (ice === 'connected' || ice === 'completed')) {
        disarm();
      }
    };
    const onIce = () => {
      const ice = pc.iceConnectionState;
      if (ice === 'connected' || ice === 'completed') {
        disarm();
        return;
      }
      release();
      if (ice === 'failed') this.announceReceiverPathBlocked(key);
    };
    track.addEventListener('unmute', release);
    pc.addEventListener('iceconnectionstatechange', onIce);
    const timer = window.setTimeout(() => {
      this.receiverStallTimers.delete(key);
      track.removeEventListener('unmute', release);
      pc.removeEventListener('iceconnectionstatechange', onIce);
      const ice = pc.iceConnectionState;
      if (ice === 'connected' || ice === 'completed') return;
      if (track.muted || ice === 'checking' || ice === 'failed') {
        this.announceReceiverPathBlocked(key);
      }
    }, RECEIVER_PATH_STALL_MS);
    this.receiverStallTimers.set(key, timer);
  }

  /**
   * VIEWER: recebi offer, criar answer
   */
  /** Offer do `relay_node` via evento Tauri `native-signal` (não repassa ao relay de novo). */
  ingestNativeRelayIceFromRust(candidate: RTCIceCandidateInit) {
    void this.handleSignalMessage({
      type: 'ice-candidate',
      from: NATIVE_RELAY_LOCAL_VIEWER,
      candidate,
      purpose: 'native-relay',
      linkRole: 'receiver',
    } as ServerMessage);
  }

  ingestNativeRelayAppSignal(message: Record<string, unknown>) {
    if (message.type !== 'offer') return;
    const sdp = message.sdp as RTCSessionDescriptionInit | undefined;
    if (!sdp) return;
    const from = typeof message.from === 'string' ? message.from : NATIVE_RELAY_LOCAL_VIEWER;
    const sharerId = typeof message.sharerId === 'string' ? message.sharerId : undefined;
    const to = typeof message.to === 'string' ? message.to : undefined;
    if (from === NATIVE_RELAY_LOCAL_VIEWER) {
      void this.handleSignalMessage({
        type: 'offer',
        from: NATIVE_RELAY_LOCAL_VIEWER,
        sdp,
        purpose: 'native-relay',
        sharerId,
      } as ServerMessage);
      return;
    }
    if (to && to !== NATIVE_RELAY_LOCAL_VIEWER) {
      this.signal.send({
        type: 'offer',
        to,
        sdp,
        purpose: 'native-relay',
        sharerId,
      });
    }
  }

  private async handleOffer(fromId: string, sdp: RTCSessionDescriptionInit, options?: NativeRelayOfferOptions) {
    // Uma oferta por vez para o mesmo peer: ofertas em rajada (relay-plan) não
    // podem abrir vários `RTCPeerConnection` concorrentes para a mesma rota.
    const connectionPeerId = options?.relayParentId ?? fromId;
    // Offer direta do sharer encerra qualquer espera pelo relay: o caminho
    // direto não pode ficar marcado como "aguardando pai" (o que segurava o
    // diagnóstico de rota e a vigilância de mídia no Desktop).
    if (!options?.relayParentId) this.awaitingRelayParentOffer.delete(connectionPeerId);
    await this.withPeerTurn(this.receiverOfferTurn, connectionPeerId, async () => {
      await this.handleOfferBody(fromId, sdp, options);
    });
  }

  private async handleOfferBody(fromId: string, sdp: RTCSessionDescriptionInit, options?: NativeRelayOfferOptions) {
    let pc: RTCPeerConnection | null = null;
    let answered = false;
    let closedOnTimeout = false;
    const connectionPeerId = options?.relayParentId ?? fromId;
    const streamPeerId = options?.streamPeerId ?? fromId;
    if (options?.relayParentId && options?.sharerId) {
      this.awaitingRelayParentOffer.delete(options.sharerId);
      // Com o direto aberto (ou abrindo), o pai só assume quando entregar.
      if (
        !options.localRelayLoopback
        && !this.relayActiveParent.has(options.sharerId)
        && (this.directIsOpening(options.sharerId) || this.relaySourceHealthy(options.sharerId))
      ) {
        this.pendingRelaySwitch.set(options.sharerId, options.relayParentId);
      }
    } else if (!options?.localRelayLoopback && !options?.relayParentId && this.nativeRelaySharers.has(fromId)) {
      if (this.relayFramesFlow(linkKey('receiver', NATIVE_RELAY_LOCAL_VIEWER)) && !this.pendingRelaySwitch.has(fromId)) {
        console.log(`[WebRTC] direto de ${fromId} dispensado: o nó relay já entrega`);
        return;
      }
      this.demoteStalledNode(fromId);
    } else if (!options?.relayParentId && !this.directReturn.has(fromId)) {
      const activeParent = this.relayActiveParent.get(fromId);
      if (activeParent && this.relayPathDelivering(fromId, activeParent)) {
        console.log(`[WebRTC] direto de ${fromId} dispensado: o relay já entrega`);
        return;
      }
      this.demoteSilentRelay(fromId);
    }
    try {
      // No WebView2 o compositor/DXGI só acorda com a janela visível. Uma
      // offer que chega enquanto a `main` está oculta (Pet) pode travar o
      // `createAnswer` até o timeout: espera a página voltar a ficar visível
      // antes de abrir o pipeline de mídia.
      await this.waitForDesktopVisibility();
      const key = linkKey('receiver', connectionPeerId);
      this.earlyIce.delete(key);
      this.earlyIce.delete(`any:${connectionPeerId}`);
      const ice = await this.readyIceConfig();
      pc = this.createPeerConnection(connectionPeerId, 'receiver', ice, streamPeerId, {
        transmissionId: options?.transmissionId,
        linkId: options?.linkId,
      });
      // O WebView2 usa os decoders do Windows (Media Foundation) e o
      // `getCapabilities` nem sempre lista todos os perfis H.264 que ele
      // decodifica. Podar a offer por essa lista deixava o H.264 da Web/str0m
      // sem perfil aceito. No Desktop a offer chega inteira; na Web continua
      // valendo o filtro (o navegador só recebe o que sabe tocar).
      const decodable = isNativeStreamDesktop()
        ? sdp.sdp || ''
        : offerWithDecodableH264(
          sdp.sdp || '',
          RTCRtpReceiver.getCapabilities('video')?.codecs,
        );
      await this.settleSoon(
        pc.setRemoteDescription(new RTCSessionDescription({ type: sdp.type, sdp: decodable })),
        4000,
        'a offer não foi aceita',
      );
      await this.flushEarlyIce(key);
      // Não mudar transceiver.direction. No Chrome isso troca a faixa que o
      // ontrack já entregou: o decoder continua e o <video> fica em readyState 0.
      // O recvonly vai só no SDP da resposta.
      // WebView2 pode levar mais de 4 s para acordar o pipeline de mídia quando
      // a janela estava oculta pelo Pet. Não abortar a negociação no meio.
      let answer: RTCSessionDescriptionInit | void;
      try {
        answer = await this.settleSoon(pc.createAnswer(), 15000, 'o navegador não gerou a resposta');
      } catch (error) {
        // `createAnswer` preso no WebView2: fecha o PC na hora para liberar o
        // pipeline e a vez do peer (`withPeerTurn`), em vez de abandoná-lo em
        // segundo plano (era isso que deixava a próxima offer bloqueada).
        closedOnTimeout = true;
        this.closeLink('receiver', connectionPeerId);
        throw error;
      }
      if (!answer || !('sdp' in answer)) throw new Error('o navegador não gerou a resposta');
      const remoteSourceStereo = inspectAudioSdp(pc.remoteDescription?.sdp).fmtp.spropStereo;
      const localSdp = configureOpusReceiverSdp(answer.sdp || '', remoteSourceStereo === '0' ? false : true);
      const localAnswer = new RTCSessionDescription({ type: answer.type, sdp: localSdp });
      // O recvonly sai só para o transmissor. setLocalDescription com essa
      // direção troca a faixa no Chrome e o elemento não pinta.
      const remoteAnswer = new RTCSessionDescription({ type: answer.type, sdp: videoAnswerRecvonly(localSdp) });
      if (options?.localRelayLoopback) {
        pc.onicecandidate = (event) => {
          if (!event.candidate) return;
          void this.tauriInvoke('push_native_relay_signal', {
            message: JSON.stringify({
              type: 'ice-candidate',
              from: NATIVE_RELAY_LOCAL_VIEWER,
              purpose: 'native-relay',
              sharerId: options.sharerId,
              candidate: event.candidate.toJSON(),
            }),
          });
        };
      } else if (options?.relayParentId) {
        pc.onicecandidate = (event) => {
          if (!event.candidate) return;
          this.signal.send({
            type: 'ice-candidate',
            to: options.relayParentId!,
            candidate: event.candidate.toJSON(),
            purpose: 'native-relay',
            sharerId: options.sharerId,
            linkRole: 'receiver',
          });
        };
      }
      await this.settleSoon(
        pc.setLocalDescription(localAnswer),
        15000,
        'o navegador não aplicou a resposta local',
      );
      if (options?.localRelayLoopback) {
        await this.tauriInvoke('push_native_relay_signal', {
          message: JSON.stringify({
            type: 'answer',
            from: NATIVE_RELAY_LOCAL_VIEWER,
            purpose: 'native-relay',
            sharerId: options.sharerId,
            sdp: remoteAnswer,
          }),
        });
      } else if (options?.relayParentId) {
        this.signal.send({
          type: 'answer',
          to: options.relayParentId,
          sdp: remoteAnswer,
          purpose: 'native-relay',
          sharerId: options.sharerId,
        });
      } else {
        this.signal.send({
          type: 'answer',
          to: fromId,
          sdp: remoteAnswer,
          linkId: options?.linkId,
          transmissionId: options?.transmissionId,
        });
      }
      answered = true;
      await this.flushEarlyIce(key);
      this.noteAudioNegotiation(key, pc);
    } catch (error) {
      if (answered) return;
      const message = error instanceof Error ? error.message : String(error);
      // A troca de rota fechou esta conexão no meio da negociação. A live já segue por
      // outra: encerrar o player aqui apagava um vídeo que estava tocando.
      if (pc && !closedOnTimeout && this.connections.get(linkKey('receiver', connectionPeerId)) !== pc) {
        console.log(`[WebRTC] offer de ${connectionPeerId} vencida pela troca de rota: ${message}`);
        return;
      }
      console.error('[WebRTC] A offer não abriu o vídeo.', error);
      window.dispatchEvent(new CustomEvent('telinha-viewer-error', { detail: message }));
      this.closeLink('receiver', connectionPeerId);
      this.onStreamEnd(streamPeerId);
    }
  }

  /**
   * A `main` pode ser revelada pelo Pet segundos antes da offer chegar. O
   * WebView2 oculto não inicializa direito o compositor/Media Foundation e o
   * `createAnswer` pode ficar pendurado. Espera a página visível (máx. 300 ms,
   * com `visibilitychange`) e um frame para o acelerador acordar.
   */
  private async waitForDesktopVisibility(): Promise<void> {
    if (!isNativeStreamDesktop() || typeof document === 'undefined') return;
    if (document.visibilityState === 'visible') return;
    await new Promise<void>((resolve) => {
      let settled = false;
      let timer = 0;
      const finish = (nextFrame: boolean) => {
        if (settled) return;
        settled = true;
        document.removeEventListener('visibilitychange', onVisibility);
        window.clearTimeout(timer);
        // Em página oculta o `requestAnimationFrame` não dispara: só espera o
        // frame quando a visibilidade realmente voltou.
        if (nextFrame) window.requestAnimationFrame(() => resolve());
        else resolve();
      };
      const onVisibility = () => {
        if (document.visibilityState === 'visible') finish(true);
      };
      timer = window.setTimeout(() => finish(document.visibilityState === 'visible'), 300);
      document.addEventListener('visibilitychange', onVisibility);
    });
  }

  /** A promise que não termina no prazo não pode segurar a resposta. */
  private settleSoon<T>(work: Promise<T>, ms: number, timeoutMessage?: string): Promise<T | void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (timeoutMessage) reject(new Error(timeoutMessage));
        else resolve();
      }, ms);
      work.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error) => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
  }

  /**
   * Recebi answer — agora configura bitrate DEPOIS da negociação
   */
  private async handleAnswer(fromId: string, sdp: RTCSessionDescriptionInit, linkId?: string) {
    const key = linkKey('sender', fromId);
    const pc = this.connections.get(key);
    const monitor = this.monitors.get(key);
    if (!pc || (linkId && monitor?.linkId && linkId !== monitor.linkId)) return;
    this.timeline.answerReceived(this.monitors.get(key)?.connectionId ?? null);
    await pc.setRemoteDescription(new RTCSessionDescription(sdp));
    await this.flushEarlyIce(key);
    this.noteAudioNegotiation(key, pc);

    // Aplicar depois da resposta remota permite ler de volta os parâmetros negociados.
    await this.configureAudioSenders(pc);
    await this.configureVideoSender(pc, key);
    this.requestSenderKeyframe(pc);
    if (isNativeStreamDesktop()) void this.syncRelayPath();
  }

  /** Quem entra no meio da live precisa de um quadro novo, sem reiniciar a captura. */
  private requestSenderKeyframe(pc: RTCPeerConnection) {
    for (const sender of pc.getSenders()) {
      if (sender.track?.kind !== 'video') continue;
      const keyframe = sender as RTCRtpSender & { generateKeyFrame?: () => Promise<void> };
      void keyframe.generateKeyFrame?.().catch(() => {});
    }
  }

  /**
   * Candidato de ICE. O `linkRole` diz em que papel a conexão deve receber o
   * candidato. Sem ele (mensagem antiga), o candidato é aplicado em todas as
   * conexões daquele peer — cada uma isolada em seu próprio try/catch, para
   * que um erro em uma não derrube as outras.
   */
  private async handleIceCandidate(fromId: string, candidate: RTCIceCandidateInit, linkRole?: LinkRole) {
    const role = asLinkRole(linkRole);
    if (role) {
      await this.addOrHoldIce(linkKey(role, fromId), candidate);
      return;
    }

    let matched = false;
    for (const [key, pc] of [...this.connections.entries()]) {
      const parsed = parseLinkKey(key);
      if (!parsed || parsed.peerId !== fromId) continue;
      matched = true;
      await this.addOrHoldIce(key, candidate, pc);
    }
    if (!matched) this.holdIce(`any:${fromId}`, candidate);
  }

  private holdIce(key: string, candidate: RTCIceCandidateInit) {
    const queued = this.earlyIce.get(key) ?? [];
    queued.push(candidate);
    this.earlyIce.set(key, queued);
  }

  private async addOrHoldIce(key: string, candidate: RTCIceCandidateInit, known?: RTCPeerConnection) {
    const pc = known ?? this.connections.get(key);
    if (shouldHoldIceCandidate(!!pc, !!pc?.remoteDescription)) {
      this.holdIce(key, candidate);
      return;
    }
    try {
      await pc!.addIceCandidate(new RTCIceCandidate(candidate));
    } catch {
      // estado já mudou
    }
  }

  private async flushEarlyIce(key: string) {
    const pc = this.connections.get(key);
    if (!pc?.remoteDescription) return;
    const peerId = parseLinkKey(key)?.peerId;
    const queued = uniqueIceCandidates([
      ...(peerId ? this.earlyIce.get(`any:${peerId}`) ?? [] : []),
      ...(this.earlyIce.get(key) ?? []),
    ]);
    if (!queued.length) return;
    this.earlyIce.delete(key);
    if (peerId) this.earlyIce.delete(`any:${peerId}`);
    for (const candidate of queued) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch {
        // candidato de uma offer anterior
      }
    }
  }

  private createPeerConnection(
    remotePeerId: string,
    role: LinkRole,
    ice: RTCConfiguration,
    streamPeerId?: string,
    diagnosticIdentity?: { transmissionId?: string | null; linkId?: string | null },
  ): RTCPeerConnection {
    const key = linkKey(role, remotePeerId);
    const tilePeerId = streamPeerId ?? remotePeerId;
    const replaced = this.connections.has(key);
    const heldIce = this.earlyIce.get(key);
    // Substitui só a conexão do MESMO papel: a do outro sentido continua viva.
    // Quem assiste continua assistindo: sem repor os ouvintes, a volta do relay ao
    // direto achava que ninguém via a live e não a pedia.
    const watchers = role === 'receiver' ? this.receiverStreamListeners.get(remotePeerId) : undefined;
    this.closeLinkByKey(key, replaced ? 'replace' : 'leave');
    if (watchers) this.receiverStreamListeners.set(remotePeerId, watchers);
    // O navegador conta PeerConnection até o GC: qualquer PC morto que ainda
    // esteja nos mapas precisa sair antes de abrir uma nova conexão.
    this.pruneDeadConnections();
    if (heldIce?.length) this.earlyIce.set(key, heldIce);

    const connectionCreatedAt = this.timeline.clock();
    let pc: RTCPeerConnection;
    try {
      pc = new RTCPeerConnection(ice);
    } catch (error) {
      // `UnknownError`/limite do navegador: limpa as órfãs e propaga sem
      // pedir stream de novo (quem chamou decide o que fazer).
      this.pruneDeadConnections();
      throw error;
    }

    this.connections.set(key, pc);
    const monitor = new ConnectionMonitor({
      pc: pc as unknown as PeerConnectionLike,
      role,
      // Receptor: enquanto o mpv mostra a live, os números de quadro/fps vêm dele.
      adjustSample: role === 'receiver' ? (sample) => applyLiveMpvStats(remotePeerId === NATIVE_RELAY_LOCAL_VIEWER ? null : remotePeerId, sample, Date.now()) : undefined,
      sessionId: this.sessionId,
      transmissionId: diagnosticIdentity?.transmissionId ?? null,
      linkId: diagnosticIdentity?.linkId ?? null,
      now: () => this.timeline.clock(),
      connectionCreatedAt,
      onFirstSample: (connectionId) => this.timeline.firstSample(connectionId),
      onConnected: (connectionId) => this.timeline.connectionEstablished(connectionId),
      sessionTimeline: () => ({
        sessionStartedAt: this.timeline.sessionStartedAt,
        events: this.timeline.snapshot(),
      }),
      getContext: () => ({
        viewerCount: role === 'sender' ? this.activeViewerCount() : null,
        configuredFps: role === 'sender' ? this.currentConfig.frameRate : null,
        streamConfig: role === 'sender' ? { ...this.currentConfig } : null,
        adaptiveState: this.abrControllers.get(key)?.getState() ?? null,
        audioCapture: role === 'sender' ? {
          requested: this.audioCapture.requested,
          audioMode: this.audioCapture.audioMode,
          trackCount: this.audioCapture.trackCount,
          returnedTracks: this.audioCapture.returnedTracks,
          readyState: this.audioCapture.readyState,
          enabled: this.audioCapture.enabled,
          muted: this.audioCapture.muted,
          displaySurface: this.audioCapture.displaySurface,
          policy: this.audioCapture.policy,
          discardReason: this.audioCapture.discardReason,
          format: this.audioCapture.format,
        } : null,
        audioLink: this.audioLink.get(key) ?? null,
        remoteAudioTracks: this.remoteAudioTracks.get(key) ?? null,
        captureProbe: role === 'sender' ? this.captureProbe : null,
        encoderProbe: (() => {
          if (role !== 'sender') return null;
          const connectionId = this.monitors.get(key)?.connectionId;
          return connectionId ? this.encoderProbes.get(connectionId) ?? null : null;
        })(),
      }),
    });
    if (isDiagnosticsRecording()) monitor.startRecording();
    if (role === 'sender') {
      for (const event of this.pendingAudioEvents) {
        monitor.recordEvent({ category: 'ÁUDIO', severity: event.severity, message: event.message, data: event.data });
      }
    }
    this.monitors.set(key, monitor);
    monitor.subscribeAny(() => {
      for (const listener of this.diagnosticsListeners) listener();
    });
    monitor.start();
    this.timeline.setViewerCount(this.activeViewerCount());
    this.timeline.peerConnectionCreated(monitor.connectionId);
    if (replaced) {
      this.timeline.reconnected(monitor.connectionId);
      monitor.recordEvent({
        category: 'SISTEMA',
        severity: 'info',
        message: 'Reconexão: a conexão anterior foi substituída.',
        data: {},
      });
    }

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.signal.send({
          type: 'ice-candidate',
          to: remotePeerId,
          candidate: event.candidate.toJSON(),
          // O papel que o RECEBEDOR deve usar nesta conexão é o oposto do meu.
          linkRole: oppositeRole(role),
          linkId: diagnosticIdentity?.linkId ?? undefined,
        });
      }
    };

    pc.ontrack = (event) => {
      if (role === 'receiver' && event.track.kind === 'video') {
        const receiver = event.receiver as RTCRtpReceiver & {
          playoutDelayHint?: number;
          jitterBufferTarget?: number;
        };
        try {
          if ('playoutDelayHint' in receiver) receiver.playoutDelayHint = 0.06;
          if ('jitterBufferTarget' in receiver) receiver.jitterBufferTarget = 60;
        } catch {
          // navegador não expõe hint de jitter buffer
        }
      }
      const eventStream = event.streams[0] ?? null;
      // str0m sem msid: event.streams vazio — não usar streams[0] vazio no player.
      const eventStreamHasTrack = eventStream != null
        && eventStream.getTracks().length > 0
        && eventStream.getTracks().some((track) => track.id === event.track.id);
      const choice = playerStreamChoice(isNativeStreamDesktop(), eventStreamHasTrack, event.track.muted);
      let remoteStream: MediaStream | null = null;
      if (choice === 'event' && eventStream && eventStreamHasTrack) {
        remoteStream = eventStream;
        this.realStreams.set(key, eventStream);
        // A cópia local deixou de ser necessária: o stream original é a fonte.
        this.syntheticStreams.delete(key);
      } else {
        remoteStream = this.syntheticStreams.get(key) ?? new MediaStream();
        this.syntheticStreams.set(key, remoteStream);
        if (!remoteStream.getTracks().some((track) => track.id === event.track.id)) {
          remoteStream.addTrack(event.track);
        }
        for (const audio of eventStream?.getAudioTracks() ?? []) {
          if (!remoteStream.getTracks().some((track) => track.id === audio.id)) {
            try {
              remoteStream.addTrack(audio);
            } catch {
              // stream remoto não aceita faixa emprestada
            }
          }
        }
      }
      if (remoteStream) {
        const updateRemoteAudio = () => {
          this.remoteAudioTracks.set(key, remoteStream!.getAudioTracks().length);
        };
        updateRemoteAudio();
        if (!this.watchedRemoteStreams.has(remoteStream)) {
          this.watchedRemoteStreams.add(remoteStream);
          remoteStream.addEventListener('addtrack', updateRemoteAudio);
          remoteStream.addEventListener('removetrack', updateRemoteAudio);
        }
        if (event.track.kind === 'video') this.timeline.firstVideo(monitor.connectionId);
        if (event.track.kind === 'audio') {
          const shown = this.syntheticStreams.get(key);
          if (shown && !shown.getTracks().some((item) => item.id === event.track.id)) {
            try {
              shown.addTrack(event.track);
            } catch {
              // o stream remoto continua com o áudio que já trouxe
            }
          }
        }
        if (event.track.kind === 'audio') {
          monitor.recordEvent({
            category: 'ÁUDIO',
            severity: 'info',
            message: 'Track de áudio recebida.',
            data: {
              estado: event.track.readyState,
              enabled: event.track.enabled ? 1 : 0,
              muted: event.track.muted ? 1 : 0,
            },
          });
        }
        // A faixa muda entra no player na hora: é o sink que faz o Chrome
        // decodificar e pedir o quadro de quem já estava ao vivo. O unmute
        // republica o MESMO stream (o `<video>` dá play de novo ao receber a
        // faixa destravada). O loader só sai quando há quadro.
        if (role === 'receiver' && event.track.kind === 'video') {
          const publishVideo = () => {
            if (this.connections.get(key) !== pc) return;
            this.publishReceiverVideo(tilePeerId, key, event.track, remoteStream);
            // Reemite o stream para o tile religar o `<video>` e chamar play()
            // assim que a track sair de `muted`.
            const holding = this.pendingRelaySwitch.get(tilePeerId) === parseLinkKey(key)?.peerId;
            if (!event.track.muted && remoteStream && !holding) {
              this.onStream({ peerId: tilePeerId, nickname: '', stream: remoteStream });
              this.emitReceiverStreamListeners(tilePeerId);
            }
          };
          event.track.addEventListener('unmute', publishVideo);
          publishVideo();
          window.setTimeout(() => void this.logReceiverInboundStats(pc, key, tilePeerId), 1200);
        } else if (
          role === 'receiver'
          && !this.notifiedPeers.has(tilePeerId)
          && remoteStream.getVideoTracks().some(receiverTrackShouldBind)
          && remoteStream.getVideoTracks().every(receiverTrackCanPlay)
        ) {
          this.notifiedPeers.add(tilePeerId);
          this.onStream({
            peerId: tilePeerId,
            nickname: '',
            stream: remoteStream,
          });
          this.emitReceiverStreamListeners(tilePeerId);
        }

        const track = event.track;
        track.onended = () => {
          if (this.connections.get(key) !== pc) return;
          if (role === 'receiver' && this.relayParentLost(remotePeerId)) return;
          this.closeLink(role, remotePeerId);
          this.onStreamEnd(tilePeerId);
        };

        track.onmute = () => {
          if (track.kind === 'audio') return;
          setTimeout(() => {
            if (this.connections.get(key) !== pc) return;
            if (track.muted && (track.readyState === 'ended' || pc.connectionState !== 'connected')) {
              if (role === 'receiver' && this.relayParentLost(remotePeerId)) return;
              this.closeLink(role, remotePeerId);
              this.onStreamEnd(remotePeerId);
            }
          }, 3000);
        };

        remoteStream.onremovetrack = () => {
          if (this.connections.get(key) !== pc) return;
          if (remoteStream.getTracks().filter(t => t.readyState === 'live').length === 0) {
            if (role === 'receiver' && this.relayParentLost(remotePeerId)) return;
            this.closeLink(role, remotePeerId);
            this.onStreamEnd(remotePeerId);
          }
        };
      }
    };

    pc.onconnectionstatechange = () => {
      if (this.connections.get(key) !== pc) return;
      const roleTag = role === 'receiver' ? ` receiver sharer=${tilePeerId}` : ' sender';
      console.log(`[WebRTC] Connection state (${key})${roleTag}: ${pc.connectionState}`);
      if (pc.connectionState === 'connected') {
        monitor.markConnected();
        this.cancelLinkDrop(key);
        // Só o direto com quem transmite (não o loopback nem um pai de relay).
        if (role === 'receiver' && tilePeerId === remotePeerId && remotePeerId !== NATIVE_RELAY_LOCAL_VIEWER) {
          this.watchThroughOwnNode(remotePeerId);
        }
      } else if (pc.connectionState === 'connecting') {
        this.cancelLinkDrop(key);
      } else if (pc.connectionState === 'failed') {
        this.cancelLinkDrop(key);
        if (role === 'receiver' && this.relayParentLost(remotePeerId)) return;
        this.closeLink(role, remotePeerId, 'failed');
        this.onStreamEnd(remotePeerId);
      } else if (pc.connectionState === 'disconnected') {
        this.armLinkDrop(key, role, remotePeerId);
      }
    };

    pc.oniceconnectionstatechange = () => {
      if (this.connections.get(key) !== pc) return;
      const roleTag = role === 'receiver' ? ` receiver sharer=${tilePeerId}` : ' sender';
      console.log(`[WebRTC] ICE state (${key})${roleTag}: ${pc.iceConnectionState}`);
      if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
        this.timeline.iceConnected(monitor.connectionId);
        if (role === 'receiver') {
          // WebView2 pode ficar com o decoder parado esperando um IDR: se a
          // faixa continuar muda depois do ICE conectar, pedimos quadro novo.
          this.scheduleReceiverKeyframeRequest(pc, key, tilePeerId);
          window.setTimeout(() => void this.logReceiverInboundStats(pc, key, tilePeerId), 2500);
        }
      }
    };

    pc.ondatachannel = (event) => {
      if (event.channel.label === RELAY_CHANNEL_LABEL) this.bindRelayChannel(remotePeerId, event.channel);
    };

    return pc;
  }

  /**
   * Uma amostra do inbound-rtp do receptor, só para diagnóstico: diz na hora se
   * os pacotes RTP do sharer estão chegando ao WebView2 e com qual codec.
   */
  private async logReceiverInboundStats(pc: RTCPeerConnection, key: string, peerId: string) {
    if (this.receiverInboundStatsLogged.has(pc)) return;
    if (this.connections.get(key) !== pc || pc.signalingState === 'closed') return;
    this.receiverInboundStatsLogged.add(pc);
    try {
      const report = await pc.getStats();
      let packetsReceived = 0;
      let bytesReceived = 0;
      let codec = 'n/d';
      report.forEach((stat) => {
        if (stat.type !== 'inbound-rtp') return;
        const inbound = stat as unknown as {
          kind?: string;
          mediaType?: string;
          packetsReceived?: number;
          bytesReceived?: number;
          codecId?: string;
        };
        if ((inbound.kind ?? inbound.mediaType) !== 'video') return;
        packetsReceived = inbound.packetsReceived ?? 0;
        bytesReceived = inbound.bytesReceived ?? 0;
        const codecStat = inbound.codecId ? report.get(inbound.codecId) : undefined;
        const mimeType = (codecStat as { mimeType?: string } | undefined)?.mimeType;
        if (mimeType) codec = mimeType;
      });
      console.log(
        `[WebRTC] receiver ${peerId} inbound-rtp (${key}): ice=${pc.iceConnectionState} packets=${packetsReceived} bytes=${bytesReceived} codec=${codec}`,
      );
    } catch (error) {
      console.warn('[WebRTC] não foi possível ler o inbound-rtp do receptor:', error);
    }
  }

  /**
   * O H.264 nativo só entrega imagem nova depois de um IDR. Quando o ICE
   * conecta e a faixa de vídeo continua `muted`, a imagem fica preta no
   * WebView2 (`live mudo`). Passados 1200 ms sem destravar, pede ao
   * transmissor uma nova offer — o encoder emite um quadro de sincronização e
   * o decoder sai do estado parado.
   */
  private scheduleReceiverKeyframeRequest(pc: RTCPeerConnection, key: string, sharerId: string) {
    const now = Date.now();
    // Um pedido por sharer a cada 15 s: sem isso um decoder teimoso entraria
    // em loop de novas offers (e de novos PeerConnections).
    if (now - (this.receiverKeyframeRequestedAt.get(sharerId) ?? 0) < 15_000) return;
    const previous = this.receiverKeyframeTimers.get(key);
    if (previous !== undefined) window.clearTimeout(previous);
    const timer = window.setTimeout(() => {
      this.receiverKeyframeTimers.delete(key);
      if (this.connections.get(key) !== pc) return;
      if (pc.connectionState === 'closed' || pc.connectionState === 'failed') return;
      const ice = pc.iceConnectionState;
      if (ice !== 'connected' && ice !== 'completed') return;
      const track = pc.getReceivers().find((receiver) => receiver.track?.kind === 'video')?.track ?? null;
      if (!track || track.readyState !== 'live' || !track.muted) return;
      // Atrás do relay, este receptor é a ligação com o pai do relay (ou o
      // loopback local do relay_node), não com o sharer. Pedir `request-stream`
      // ao host abriria uma offer direta concorrente com a rota do relay; quem
      // pede quadro novo ao host é o próprio relay_node (`relay-keyframe-request`).
      const linkPeerId = parseLinkKey(key)?.peerId;
      if (this.awaitingRelayParentOffer.has(sharerId) || (linkPeerId && linkPeerId !== sharerId)) {
        console.log(`[WebRTC] vídeo de ${sharerId} continua mudo após ICE: rota pelo relay, sem pedir offer direta`);
        return;
      }
      this.receiverKeyframeRequestedAt.set(sharerId, Date.now());
      console.log(`[WebRTC] vídeo de ${sharerId} continua mudo após ICE: pedindo quadro novo`);
      this.signal.send({ type: 'request-stream', sharerId });
    }, 1200);
    this.receiverKeyframeTimers.set(key, timer);
  }

  /**
   * Última amostra do monitor. Não chama getStats.
   * O FPS é o medido na direção desta extremidade; zero não vira o FPS configurado.
   */
  async getConnectionStats(peerId: string): Promise<ConnectionStats | null> {
    const key = this.resolveLinkKey(peerId);
    const snapshot = key ? this.monitors.get(key)?.getSnapshot() ?? null : null;
    if (!snapshot) return null;
    return snapshotToConnectionStats(snapshot);
  }

  subscribeStats(peerId: string, listener: (snapshot: DiagnosticsSnapshot) => void): () => void {
    // A live pode trocar de conexão (direta, repasse, nó local): a assinatura acompanha.
    let current: ConnectionMonitor | undefined;
    let release: () => void = () => {};
    const attach = () => {
      const key = this.resolveLinkKey(peerId);
      const monitor = key ? this.monitors.get(key) : undefined;
      if (!monitor || monitor === current) return;
      release();
      current = monitor;
      release = monitor.subscribe(listener);
    };
    attach();
    const timer = setInterval(attach, 1_000);
    return () => {
      clearInterval(timer);
      release();
    };
  }

  subscribeDiagnostics(listener: () => void): () => void {
    this.diagnosticsListeners.add(listener);
    return () => this.diagnosticsListeners.delete(listener);
  }

  pushPlayback(peerId: string, sample: PlaybackSample): boolean {
    const key = this.resolveLinkKey(peerId);
    return key ? this.monitors.get(key)?.pushPlayback(sample) ?? false : false;
  }

  pushAudioPlayback(peerId: string, report: AudioPlaybackReport): boolean {
    const key = this.resolveLinkKey(peerId);
    return key ? this.monitors.get(key)?.pushAudioPlayback(report) ?? false : false;
  }

  getAudioNotice(): string | null {
    const capture = this.audioCapture;
    if (!capture.requested || capture.audioMode === 'off' || capture.audioMode === null) return null;
    if (capture.returnedTracks !== 0) return null;
    return capture.message ?? captureUnavailableMessage(capture.displaySurface);
  }

  getSenderSnapshots(): DiagnosticsSnapshot[] {
    const snapshots: DiagnosticsSnapshot[] = [];
    for (const monitor of this.monitors.values()) {
      if (monitor.role !== 'sender' || monitor.isStopped) continue;
      const snapshot = monitor.getSnapshot();
      if (snapshot) snapshots.push(snapshot);
    }
    return snapshots;
  }

  downloadDiagnostics(peerId: string) {
    const key = this.resolveLinkKey(peerId);
    const monitor = key ? this.monitors.get(key) : undefined;
    if (!monitor) return;
    const report = monitor.exportReport();
    triggerJsonDownload(reportFilename(report.role, report.connectionId), report);
  }

  /** Um arquivo com as conexões de envio abertas e as que já fecharam. Sem espectador, `connections` fica vazio. */
  downloadSenderDiagnostics(
    nativeStream: NativeStreamReport | null = null,
    nativePipelineError: string | null = null,
    share: { mode: ShareMode | null; reason: string | null } = { mode: null, reason: null },
  ) {
    const connections = [];
    for (const monitor of this.monitors.values()) {
      if (monitor.role !== 'sender' || monitor.isStopped) continue;
      connections.push(monitor.exportReport());
    }
    const envelope = buildHostEnvelope({
      sessionId: this.sessionId,
      connections,
      closedConnections: this.closedSenders,
      nativeStream,
      nativePipelineError,
      shareMode: share.mode,
      shareModeReason: share.reason,
    });
    triggerJsonDownload(reportFilename('sender', 'sessao'), envelope);
  }

  /** PeerIds conectados, sem o prefixo de papel e sem repetição. */
  getConnectedPeerIds(): string[] {
    const peerIds = new Set<string>();
    for (const key of this.connections.keys()) {
      const parsed = parseLinkKey(key);
      if (parsed) peerIds.add(parsed.peerId);
    }
    return Array.from(peerIds);
  }

  /**
   * Sonda do aviso de imagem: lê a conexão que recebe a live de `sharerId`, direta ou pelo pai do repasse.
   * Sem conexão ainda, devolve null (o relator trata como sem imagem e sem rota).
   */
  private async probeWatch(sharerId: string): Promise<WatchProbe | null> {
    const parent = this.nativeRelaySharers.has(sharerId) ? NATIVE_RELAY_LOCAL_VIEWER : this.relayActiveParent.get(sharerId);
    const viaRelayPeer = parent !== undefined && parent !== sharerId;
    const pc = this.connections.get(viaRelayPeer ? linkKey('receiver', parent) : linkKey('receiver', sharerId));
    if (!pc) return null;
    const stats = await pc.getStats();
    const reports: StatsReportLike[] = [];
    stats.forEach((report) => reports.push(report as unknown as StatsReportLike));
    return probeFromStats(reports, pc.iceConnectionState, viaRelayPeer);
  }

  /**
   * Chave interna de um peer: primeiro o papel `receiver` (a live que eu
   * assisto), depois o `sender` (a live que eu transmito).
   */
  private resolveLinkKey(peerId: string): string | null {
    // Live que chega por um repasse (ou pelo nó local): a conexão leva o id do pai, não o de quem transmite.
    const parent = this.nativeRelaySharers.has(peerId) ? NATIVE_RELAY_LOCAL_VIEWER : this.relayActiveParent.get(peerId);
    if (parent && parent !== peerId && this.monitors.has(linkKey('receiver', parent))) return linkKey('receiver', parent);
    const receiverKey = linkKey('receiver', peerId);
    if (this.monitors.has(receiverKey) || this.connections.has(receiverKey)) return receiverKey;
    const senderKey = linkKey('sender', peerId);
    if (this.monitors.has(senderKey) || this.connections.has(senderKey)) return senderKey;
    return null;
  }

  private activeViewerCount(): number {
    let count = 0;
    for (const monitor of this.monitors.values()) {
      if (monitor.role === 'sender' && !monitor.isStopped) count += 1;
    }
    return count;
  }

  private applySenderBitrate(pc: RTCPeerConnection, bitrate: number) {
    const videoSender = pc.getSenders().find(sender => sender.track?.kind === 'video');
    if (!videoSender) return;
    try {
      const params = videoSender.getParameters();
      if (!params.encodings || params.encodings.length === 0) {
        params.encodings = [{}];
      }
      params.encodings[0].maxBitrate = bitrate;
      videoSender.setParameters(params).catch((error) => {
        console.warn('[ABR] Falha ao aplicar bitrate:', error);
      });
    } catch (error) {
      console.warn('[ABR] Erro ao configurar params:', error);
    }
  }

  private async startPreparedShare(config: StreamConfig | undefined, stream: MediaStream): Promise<MediaStream> {
    const cfg = config ?? this.currentConfig;
    const mode: AudioMode = stream.getAudioTracks().length > 0 && cfg.audio !== false
      ? (cfg.audioMode && cfg.audioMode !== 'off' ? cfg.audioMode : 'system')
      : 'off';
    this.currentConfig = { ...cfg, audio: mode !== 'off', audioMode: mode };
    const videoTrack = stream.getVideoTracks()[0] ?? null;
    if (!videoTrack) {
      stream.getTracks().forEach((track) => track.stop());
      throw new Error('A captura nativa não devolveu vídeo.');
    }
    videoTrack.contentHint = 'motion';
    const prepared = this.scopeNativeAudio(stream, mode);
    // O canvas e o loopback entram como localStream. A oferta usa preferVideoCodecs
    // (VP9, depois H.264) e a resposta aplica configureVideoSender e configureAudioSenders.
    this.surfacePump = null;
    this.localStream = stream;
    this.notePreparedAudio(stream, mode, prepared);
    this.bindCaptureTrack(videoTrack, prepared.surface === 'unknown' ? null : prepared.surface);
    this.announceSharing();
    this.timeline.transmissionStarted();
    this.restartPreviewCapture();
    return stream;
  }

  /** A captura nativa já escolheu o áudio. Superfície ausente continua vazia. */
  private scopeNativeAudio(stream: MediaStream, mode: AudioMode): PreparedShare {
    const surface = readDisplaySurface(displayScope(stream));
    const returned = stream.getAudioTracks().length;
    if (mode === 'off') {
      for (const track of [...stream.getAudioTracks()]) {
        track.stop();
        stream.removeTrack(track);
      }
      const message = disabledAudioMessage();
      return {
        surface,
        decision: { keepAudio: false, policy: 'off', message },
        returned,
        kept: 0,
        message,
      };
    }
    if (returned === 0) {
      const message = captureUnavailableMessage(null);
      return {
        surface,
        decision: { keepAudio: false, policy: 'native-loopback', message },
        returned,
        kept: 0,
        message,
      };
    }
    return {
      surface,
      decision: { keepAudio: true, policy: 'native-loopback', message: null },
      returned,
      kept: returned,
      message: null,
    };
  }

  private notePreparedAudio(stream: MediaStream, mode: AudioMode, prepared: PreparedShare) {
    const track = stream.getAudioTracks()[0] ?? null;
    const videoTrack = stream.getVideoTracks()[0] ?? null;
    let surfaceSettings: Record<string, unknown> | null = null;
    try {
      const settings = videoTrack?.getSettings();
      if (settings && typeof settings === 'object' && 'suppressLocalAudioPlayback' in settings) {
        const value = (settings as { suppressLocalAudioPlayback?: unknown }).suppressLocalAudioPlayback;
        surfaceSettings = { suppressLocalAudioPlayback: value };
      }
    } catch {
      surfaceSettings = null;
    }
    this.hasAudioTrack = prepared.kept > 0;
    this.audioCapture = {
      requested: mode !== 'off',
      audioMode: mode,
      trackCount: prepared.kept,
      returnedTracks: prepared.returned,
      readyState: track?.readyState ?? null,
      enabled: track ? track.enabled : null,
      muted: track ? track.muted : null,
      displaySurface: prepared.surface === 'unknown' ? null : prepared.surface,
      policy: prepared.decision.policy,
      discardReason: prepared.kept > 0 ? null : prepared.message,
      message: prepared.message,
      format: readAudioCapture(track, surfaceSettings),
    };
    this.observeAudioTracks(stream);
    if (prepared.message) console.warn(`[WebRTC] ${prepared.message}`);
    if (mode !== 'off' && prepared.kept === 0) {
      this.rememberAudio('atenção', prepared.message ?? 'Áudio não autorizado para transmissão.', {
        superficie: prepared.surface,
        politica: prepared.decision.policy,
        devolvidas: prepared.returned,
        autorizadas: prepared.kept,
      });
    } else if (prepared.kept > 0) {
      this.rememberAudio('info', 'Track de áudio autorizada. O envio só conta quando os pacotes aumentam.', {
        tracks: prepared.kept,
        politica: prepared.decision.policy,
      });
    }
    this.onAudioStatus?.(this.hasAudioTrack);
  }

  private refreshAudioCapture(stream: MediaStream | null) {
    const tracks = stream?.getAudioTracks() ?? [];
    const track = tracks[0] ?? null;
    this.audioCapture.trackCount = tracks.length;
    this.audioCapture.readyState = track?.readyState ?? null;
    this.audioCapture.enabled = track ? track.enabled : null;
    this.audioCapture.muted = track ? track.muted : null;
    this.hasAudioTrack = tracks.length > 0;
  }

  private observeAudioTracks(stream: MediaStream) {
    const refresh = () => this.refreshAudioCapture(this.localStream);
    for (const track of stream.getAudioTracks()) {
      track.addEventListener('mute', () => {
        refresh();
        this.rememberAudio('atenção', 'A track de áudio ficou muted na origem.', {});
      });
      track.addEventListener('unmute', () => {
        refresh();
        this.rememberAudio('info', 'A track de áudio saiu de muted.', {});
      });
      track.addEventListener('ended', () => {
        refresh();
        this.rememberAudio('crítico', 'A track de áudio encerrou.', {});
      });
    }
  }

  private rememberAudio(
    severity: 'info' | 'atenção' | 'crítico',
    message: string,
    data: Record<string, number | string | null>,
  ) {
    this.pendingAudioEvents.push({ severity, message, data });
    for (const monitor of this.monitors.values()) {
      if (monitor.role !== 'sender' || monitor.isStopped) continue;
      monitor.recordEvent({ category: 'ÁUDIO', severity, message, data });
    }
  }

  /** Depois da troca de fonte, o diagnóstico precisa saber se o canal tem faixa. */
  private refreshAudioSenderLinks() {
    for (const [key, pc] of this.connections) {
      const link = this.audioLink.get(key);
      if (!link || parseLinkKey(key)?.role !== 'sender') continue;
      this.audioLink.set(key, { ...link, senderAttached: audioSendersOf(pc).some((sender) => sender.track !== null) });
    }
  }

  private noteAudioNegotiation(key: string, pc: RTCPeerConnection) {
    const result = negotiationFromSdp(pc.localDescription?.sdp, pc.remoteDescription?.sdp);
    const current = this.audioLink.get(key);
    const sender = this.monitors.get(key)?.role === 'sender';
    this.audioLink.set(key, {
      senderAttached: sender ? (current?.senderAttached ?? false) : false,
      negotiated: result.negotiated,
      direction: result.direction,
      local: result.local,
      remote: result.remote,
    });
    this.monitors.get(key)?.recordEvent({
      category: 'ÁUDIO',
      severity: result.negotiated ? 'info' : 'atenção',
      message: result.negotiated ? 'Negociação de áudio concluída.' : 'Negociação sem seção de áudio.',
      data: { direcao: result.direction, codec: result.codecs[0] ?? null },
    });
  }

  /**
   * Troca a resolução da live SEM derrubar o compartilhamento.
   *
   * Cada conexão de papel `sender` recebe seu próprio `setParameters`
   * (maxBitrate/maxFramerate/degradationPreference) com try/catch individual:
   * uma falha não derruba as demais nem a transmissão. O ABR é recriado com o
   * novo teto, no mesmo padrão de configureVideoSender.
   *
   * Na tela inteira o teto é só de altura: cada clone e a track local recebem
   * o novo `height.max`, sem teto de largura. A janela muda o alvo do canvas.
   * A aba não recebe teto de tamanho: a escala fica no `scaleResolutionDownBy`.
   *
   * Devolve false só quando nenhuma conexão aceitou a mudança — nesse caso o
   * valor anterior continua valendo e a UI avisa.
   */
  async setStreamResolution(resolution: '2160' | '1080' | '720' | '480'): Promise<boolean> {
    const target = RESOLUTION_MAP[resolution];
    if (!target) return false;

    const previous = this.currentConfig.resolution;
    const fps = this.currentConfig.frameRate;
    const constraints = captureVideoConstraints(target, fps);

    this.currentConfig = { ...this.currentConfig, resolution };

    let attempted = 0;
    let applied = 0;
    for (const [key, pc] of [...this.connections.entries()]) {
      const parsed = parseLinkKey(key);
      if (!parsed || parsed.role !== 'sender') continue;
      const videoSender = pc.getSenders().find((sender) => sender.track?.kind === 'video');
      if (!videoSender) continue;
      attempted += 1;
      const maxBitrate = this.uplinkCap(parsed.peerId);
      try {
        const params = videoSender.getParameters();
        if (!params.encodings || params.encodings.length === 0) {
          params.encodings = [{}];
        }
        const height = videoSender.track?.getSettings().height;
        params.encodings[0].scaleResolutionDownBy = resolutionScaleDownBy(
          typeof height === 'number' ? height : Number.NaN,
          target.height,
        );
        writeEncodingBitrate(params.encodings[0], maxBitrate);
        params.encodings[0].maxFramerate = fps;
        // @ts-ignore - degradationPreference exists but TypeScript doesn't know about it
        params.degradationPreference = VIDEO_DEGRADATION_PREFERENCE;
        await videoSender.setParameters(params);
        applied += 1;
        if (!this.surfacePump && this.limitsCaptureSize(videoSender.track)) {
          try {
            await videoSender.track?.applyConstraints(constraints);
            const nextHeight = videoSender.track?.getSettings().height;
            const nextScale = resolutionScaleDownBy(
              typeof nextHeight === 'number' ? nextHeight : Number.NaN,
              target.height,
            );
            if (nextScale !== params.encodings[0].scaleResolutionDownBy) {
              const refreshed = videoSender.getParameters();
              if (!refreshed.encodings || refreshed.encodings.length === 0) refreshed.encodings = [{}];
              refreshed.encodings[0].scaleResolutionDownBy = nextScale;
              writeEncodingBitrate(refreshed.encodings[0], maxBitrate);
              refreshed.encodings[0].maxFramerate = fps;
              // @ts-ignore - degradationPreference exists but TypeScript doesn't know about it
              refreshed.degradationPreference = VIDEO_DEGRADATION_PREFERENCE;
              await videoSender.setParameters(refreshed);
            }
          } catch (error) {
            console.warn(`[WebRTC] Captura de ${key} recusou ${resolution}p (best effort):`, error);
          }
        }
        // O ABR nasce com um teto fixo: recria com o teto da nova resolução.
        this.restartAbr(pc, key, maxBitrate);
        console.info(`[WebRTC] Resolução ${resolution}p aplicada em ${key} (teto ${(maxBitrate / 1_000_000).toFixed(1)} Mbps)`);
      } catch (error) {
        console.warn(`[WebRTC] Falha ao aplicar ${resolution}p em ${key}:`, error);
      }
    }

    if (attempted > 0 && applied === 0) {
      // Nenhuma conexão aceitou: o valor anterior continua valendo.
      this.currentConfig = { ...this.currentConfig, resolution: previous };
      return false;
    }

    if (this.surfacePump) {
      this.surfacePump.setTarget(target);
      this.queueSurfaceScale();
      await this.scaleChain;
      await this.refreshSenderScale();
      return true;
    }

    // A track local é a origem dos clones de quem entrar depois.
    // Aba não recebe teto de tamanho: a altura acima do preset fica no scale.
    const track = this.localStream?.getVideoTracks()[0];
    if (track && this.limitsCaptureSize(track)) {
      try {
        await track.applyConstraints(constraints);
      } catch (error) {
        console.warn('[WebRTC] Captura recusou a nova resolução (best effort):', error);
      }
    }

    return true;
  }

  /** Uma queda curta não encerra. Tela cheia e o celular trocam o estado para `disconnected` e voltam. */
  private armLinkDrop(key: string, role: LinkRole, peerId: string) {
    if (this.linkDropTimers.has(key)) return;
    const timer = window.setTimeout(() => {
      this.linkDropTimers.delete(key);
      const pc = this.connections.get(key);
      if (!pc) return;
      if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed') {
        if (role === 'receiver' && this.relayParentLost(peerId)) return;
        this.closeLink(role, peerId, 'failed');
        this.onStreamEnd(peerId);
      }
    }, 8000);
    this.linkDropTimers.set(key, timer);
  }

  private cancelLinkDrop(key: string) {
    const timer = this.linkDropTimers.get(key);
    if (timer === undefined) return;
    window.clearTimeout(timer);
    this.linkDropTimers.delete(key);
  }

  /** Fecha a conexão de um papel específico (`sender` ou `receiver`). */
  private closeLink(role: LinkRole, peerId: string, cause: LinkCloseCause = 'leave') {
    this.closeLinkByKey(linkKey(role, peerId), cause);
  }

  /** Fecha os dois papéis de um peer. */
  private closePeer(peerId: string, cause: LinkCloseCause = 'leave') {
    this.closeLink('receiver', peerId, cause);
    this.closeLink('sender', peerId, cause);
  }

  /** Remove dos mapas qualquer PC que o navegador já fechou ou marcou como falho. */
  private pruneDeadConnections() {
    for (const [key, pc] of [...this.connections]) {
      if (pc.connectionState !== 'closed' && pc.connectionState !== 'failed') continue;
      this.closeLinkByKey(key, 'replace');
    }
    for (const [key, pc] of [...this.fanoutPcs]) {
      if (pc.connectionState !== 'closed' && pc.connectionState !== 'failed') continue;
      this.closeFanout(key);
    }
  }

  private closeLinkByKey(key: string, cause: LinkCloseCause = 'leave') {
    this.clearReceiverStallGuard(key);
    const keyframeTimer = this.receiverKeyframeTimers.get(key);
    if (keyframeTimer !== undefined) window.clearTimeout(keyframeTimer);
    this.receiverKeyframeTimers.delete(key);
    this.receiverStallAnnounced.delete(key);
    this.cancelLinkDrop(key);
    this.earlyIce.delete(key);
    this.syntheticStreams.delete(key);
    this.realStreams.delete(key);
    const parsed = parseLinkKey(key);
    if (parsed?.role === 'receiver') {
      this.receiverStreamListeners.delete(parsed.peerId);
      this.notifiedPeers.delete(parsed.peerId);
    }
    const monitor = this.monitors.get(key);
    const pc = this.connections.get(key);
    this.connections.delete(key);
    if (monitor) {
      const report = monitor.isRecording ? monitor.exportReport() : null;
      const archived = report && monitor.role === 'sender' ? report : null;
      const closedAt = archived ? this.timeline.clock() : null;
      if (report) void archiveDiagnosticReport(report, cause, `active:${report.sessionId}:${report.connectionId}:${monitor.recordingArchiveId}`);
      this.encoderProbes.delete(monitor.connectionId);
      monitor.stop();
      this.monitors.delete(key);
      const countsAsLeave = cause === 'leave' || cause === 'failed';
      if (countsAsLeave) {
        this.timeline.setViewerCount(this.activeViewerCount());
        if (parsed?.role === 'sender') {
          this.previewWatchingPeers.delete(parsed.peerId);
        }
      }
      this.timeline.connectionClosed(monitor.connectionId);
      if (countsAsLeave && monitor.role === 'sender') {
        this.timeline.viewerDisconnected(monitor.connectionId);
      }
      if (archived && closedAt !== null) {
        archived.timeline = this.timeline.snapshot();
        this.closedSenders = retainClosedSender(this.closedSenders, {
          closedAt,
          reason: archivedCloseReason(cause),
          report: archived,
        });
      }
    }
    if (pc) {
      // Para tracks de vídeo clonadas (criadas em createOfferForViewer)
      for (const sender of pc.getSenders()) {
        if (sender.track?.kind === 'video' && sender.track !== this.localStream?.getVideoTracks()[0]) {
          sender.track.stop();
        }
      }
      pc.close();
    }
    // A notificação de live é por peer e vale para o papel receiver.
    if (parsed?.role === 'sender') this.stopRelayPump(parsed.peerId);
    if (parsed?.role === 'receiver') this.notifiedPeers.delete(parsed.peerId);
    this.audioLink.delete(key);
    this.remoteAudioTracks.delete(key);

    const abr = this.abrControllers.get(key);
    if (abr) {
      abr.stop();
      this.abrControllers.delete(key);
    }
  }

  /** Aba e janela não recebem `width`/`height`. O teto de altura fica na tela inteira. */
  private limitsCaptureSize(track?: MediaStreamTrack | null): boolean {
    const fromTrack = track?.getSettings().displaySurface;
    const surface = typeof fromTrack === 'string' ? fromTrack : this.audioCapture.displaySurface;
    return surface !== 'browser' && surface !== 'window';
  }

  /**
   * Escala do encoder pela altura da faixa que está saindo.
   * Canvas na altura do alvo e captura que já cabe devolvem 1.
   */
  private currentScaleDown(): number {
    const target = RESOLUTION_MAP[this.currentConfig.resolution];
    const height = this.localStream?.getVideoTracks()[0]?.getSettings().height;
    if (!target || typeof height !== 'number') return 1;
    return resolutionScaleDownBy(height, target.height);
  }

  /** Janela e aba: só frameRate. Tela inteira: teto de altura, sem teto de largura. */
  private async applySurfaceConstraints(track: MediaStreamTrack, surface: string): Promise<void> {
    const fps = this.currentConfig.frameRate;
    const target = RESOLUTION_MAP[this.currentConfig.resolution];
    const constraints = surface === 'window' || surface === 'browser' || !target
      ? captureFrameRateConstraints(fps)
      : captureVideoConstraints(target, fps);
    try {
      await track.applyConstraints(constraints);
    } catch (error) {
      console.warn('[WebRTC] Captura recusou as constraints da superfície:', error);
    }
  }

  /** Mede a track de origem e faz o fim da captura encerrar a transmissão. */
  private bindCaptureTrack(outbound: MediaStreamTrack | null, surface: string | null) {
    const source = this.surfacePump?.source ?? outbound;
    if (!source) return;
    const requested = RESOLUTION_MAP[this.currentConfig.resolution];
    this.captureProbe = readCaptureProbe({
      label: this.currentConfig.resolution,
      width: requested?.width ?? null,
      height: requested?.height ?? null,
      frameRate: this.currentConfig.frameRate,
    }, source);
    console.info('[WebRTC] Captura', this.captureProbe);
    const measuredSurface = source.getSettings().displaySurface;
    const hintSurface = surface ?? (typeof measuredSurface === 'string' ? measuredSurface : null);
    if (outbound) outbound.contentHint = contentHintForSurface(hintSurface);
    source.onended = () => {
      this.stopScreenShare();
    };
    const settings = source.getSettings();
    console.log(`[WebRTC] Video track settings: ${settings.width}x${settings.height} @ ${settings.frameRate}fps (superfície: ${settings.displaySurface ?? 'n/d'}, contentHint: ${outbound?.contentHint ?? 'n/d'})`);
  }

  /**
   * Troca a track do canvas para a nova taxa sem derrubar a sala.
   * O `onended` da track antiga vai para a nova: parar a antiga não pode
   * parecer que a pessoa encerrou o compartilhamento.
   */
  private async swapSurfaceFrameRate(frameRate: number): Promise<boolean> {
    const pump = this.surfacePump;
    const local = this.localStream;
    if (!pump?.engaged || !local) return false;
    const { previous, next } = pump.retargetFrameRate(frameRate);
    next.onended = previous.onended;
    previous.onended = null;
    const videoSenders: TrackSenderLike[] = [];
    for (const [key, pc] of [...this.connections.entries()]) {
      const parsed = parseLinkKey(key);
      if (!parsed || parsed.role !== 'sender') continue;
      for (const sender of pc.getSenders()) {
        if (sender.track?.kind === 'video') videoSenders.push(sender);
      }
    }
    if (videoSenders.length > 0) {
      const report = await replaceTrackOnSenders(videoSenders, () => {
        const clone = next.clone();
        clone.contentHint = 'motion';
        return clone;
      });
      if (report.attempted > 0 && report.replaced === 0) {
        next.onended = null;
        pump.restore(previous);
        return false;
      }
    }
    if (local.getVideoTracks().includes(previous)) local.removeTrack(previous);
    if (!local.getVideoTracks().includes(next)) local.addTrack(next);
    pump.release(previous);
    return true;
  }

  /** Liga ou desliga o canvas quando o resize cruza o alvo, sem derrubar a sala. */
  private queueSurfaceScale() {
    const epoch = this.scaleEpoch;
    this.scaleChain = this.scaleChain
      .then(() => {
        if (epoch !== this.scaleEpoch) return;
        return this.applySurfaceScale();
      })
      .catch((error) => {
        console.warn('[WebRTC] Falha ao ajustar a escala da captura:', error);
      });
  }

  /** `motion` em toda superfície, inclusive nos clones enviados. */
  private applyHintToSenders(hint: 'detail' | 'motion') {
    const outbound = this.localStream?.getVideoTracks()[0];
    if (outbound) outbound.contentHint = hint;
    for (const [key, pc] of this.connections) {
      const parsed = parseLinkKey(key);
      if (!parsed || parsed.role !== 'sender') continue;
      for (const sender of pc.getSenders()) {
        if (sender.track?.kind === 'video') sender.track.contentHint = hint;
      }
    }
  }

  /** Reaplica teto, piso, escala e áudio depois que a fonte enviada mudou. */
  private async reconfigureActiveSenders() {
    for (const [key, pc] of [...this.connections.entries()]) {
      const parsed = parseLinkKey(key);
      if (!parsed || parsed.role !== 'sender') continue;
      await this.configureAudioSenders(pc);
      await this.configureVideoSender(pc, key);
    }
  }

  private async applySurfaceScale() {
    const pump = this.surfacePump;
    const local = this.localStream;
    if (!pump || !local) return;
    const wasEngaged = pump.engaged;
    const want = pump.needsUpscale;
    const sendingCanvas = wasEngaged && local.getVideoTracks()[0] === pump.track;
    if (want && sendingCanvas) return;
    if (!want && !wasEngaged) {
      await this.refreshSenderScale();
      return;
    }

    if (want) {
      const track = pump.engage();
      const ok = await this.swapOutboundVideo(track);
      if (!ok && !wasEngaged) pump.disengage();
    } else if (pump.engaged) {
      const ok = await this.swapOutboundVideo(pump.source);
      if (ok) pump.disengage();
    }
    await this.refreshSenderScale();
  }

  /**
   * Troca a track enviada entre a captura nativa e o canvas.
   * O `onended` que encerra a sala acompanha a track que está na prévia.
   * A track original, quando não é a enviada, continua encerrando a sala se o navegador a parar.
   */
  private async swapOutboundVideo(next: MediaStreamTrack): Promise<boolean> {
    const local = this.localStream;
    const pump = this.surfacePump;
    if (!local || local.getVideoTracks()[0] === next) return true;
    const previous = local.getVideoTracks()[0] ?? null;
    const source = pump?.source ?? null;
    const sourceEnded = source?.onended ?? null;
    const measured = source?.getSettings().displaySurface;
    next.contentHint = contentHintForSurface(typeof measured === 'string' ? measured : null);
    if (previous) {
      next.onended = previous.onended;
      previous.onended = null;
    }
    if (source && next !== source) {
      source.onended = () => this.stopScreenShare();
    }
    const videoSenders: TrackSenderLike[] = [];
    for (const [key, pc] of [...this.connections.entries()]) {
      const parsed = parseLinkKey(key);
      if (!parsed || parsed.role !== 'sender') continue;
      for (const sender of pc.getSenders()) {
        if (sender.track?.kind === 'video') videoSenders.push(sender);
      }
    }
    if (videoSenders.length > 0) {
      const report = await replaceTrackOnSenders(videoSenders, () => {
        const clone = next.clone();
        clone.contentHint = next.contentHint || 'motion';
        return clone;
      });
      if (report.attempted > 0 && report.replaced === 0) {
        if (previous) {
          previous.onended = next.onended;
          next.onended = null;
        }
        if (source) source.onended = sourceEnded;
        return false;
      }
    }
    if (previous && local.getVideoTracks().includes(previous)) local.removeTrack(previous);
    if (!local.getVideoTracks().includes(next)) local.addTrack(next);
    if (previous && previous !== source && previous !== next) {
      if (pump) pump.release(previous);
      else previous.stop();
    }
    return true;
  }

  /** Atualiza a escala pela altura atual. balanced equilibra FPS e resolução. Não mexe no teto do ABR. */
  private async refreshSenderScale() {
    const scale = this.currentScaleDown();
    for (const [key, pc] of [...this.connections.entries()]) {
      const parsed = parseLinkKey(key);
      if (!parsed || parsed.role !== 'sender') continue;
      const videoSender = pc.getSenders().find((sender) => sender.track?.kind === 'video');
      if (!videoSender) continue;
      try {
        const params = videoSender.getParameters();
        if (!params.encodings || params.encodings.length === 0) params.encodings = [{}];
        params.encodings[0].scaleResolutionDownBy = scale;
        // @ts-ignore - degradationPreference exists but TypeScript doesn't know about it
        params.degradationPreference = VIDEO_DEGRADATION_PREFERENCE;
        await videoSender.setParameters(params);
      } catch (error) {
        console.warn(`[WebRTC] Falha ao atualizar a escala em ${key}:`, error);
      }
    }
  }

  private fitsRelayTree(peerId: string): boolean {
    return canJoinRelayTree(this.desktopPeers.has(peerId), this.relayAnnouncements.get(peerId)?.relayProtocol);
  }

  private noteDesktopPeer(peerId: string, isDesktop: boolean) {
    if (isDesktop) this.desktopPeers.add(peerId);
    else this.desktopPeers.delete(peerId);
  }

  private forgetDesktopPeer(peerId: string) {
    this.desktopPeers.delete(peerId);
    this.relayAnnouncements.delete(peerId);
    this.relayChannels.delete(peerId);
    this.uplinkCaps.delete(peerId);
    this.uplinkAppliedAt.delete(peerId);
    this.closeFanout(peerId);
  }

  private senderPeerIds(): string[] {
    const ids: string[] = [];
    for (const key of this.connections.keys()) {
      const parsed = parseLinkKey(key);
      if (parsed?.role === 'sender') ids.push(parsed.peerId);
    }
    return ids;
  }

  private baseUplink(): number {
    return BITRATE_MAP[this.currentConfig.resolution] || 8_000_000;
  }

  /** `availableOutgoingBitrate` da conexão com esse espectador. null se ainda não mediu. */
  private measuredOutgoingBitrate(peerId: string): number | null {
    const value = this.monitors.get(linkKey('sender', peerId))?.getSnapshot()?.sample.network.availableOutgoingBitrate;
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
    return value;
  }

  /** Desktop divide o teto entre as conexões diretas. Web e Safari ficam no teto da resolução. */
  private uplinkCap(peerId: string): number {
    const base = this.baseUplink();
    if (!isNativeStreamDesktop()) return base;
    if (relayTargetIds(this.relayPlan).includes(peerId)) return base;
    const directs = directSenderIds(this.senderPeerIds(), this.relayPlan);
    return directBitrateCeiling(base, Math.max(1, directs.length), this.measuredOutgoingBitrate(peerId));
  }

  private applyUplinkCaps() {
    if (!isNativeStreamDesktop()) return;
    const now = Date.now();
    for (const peerId of this.senderPeerIds()) {
      const cap = this.uplinkCap(peerId);
      const previous = this.uplinkCaps.get(peerId);
      const appliedAt = this.uplinkAppliedAt.get(peerId);
      const elapsed = appliedAt === undefined ? null : now - appliedAt;
      if (!shouldRefreshUplinkCap(previous, cap, elapsed)) continue;
      this.uplinkCaps.set(peerId, cap);
      this.uplinkAppliedAt.set(peerId, now);
      const key = linkKey('sender', peerId);
      const pc = this.connections.get(key);
      if (!pc) continue;
      this.restartAbr(pc, key, cap);
      this.applySenderBitrate(pc, cap);
    }
  }

  private startRelayLoop() {
    if (this.relayTimer) return;
    this.relayTimer = setInterval(() => {
      void this.refreshRelayPlan();
    }, 2000);
  }

  private stopRelayLoop() {
    if (!this.relayTimer) return;
    clearInterval(this.relayTimer);
    this.relayTimer = null;
  }

  private async tauriInvoke<T>(command: string, args?: Record<string, unknown>): Promise<T | null> {
    try {
      const mod = await import('@tauri-apps/api/core');
      return await mod.invoke<T>(command, args);
    } catch {
      return null;
    }
  }

  private readPath(peerId: string): { rttMs: number; jitterMs: number; loss: number } | null {
    const sample = this.monitors.get(linkKey('sender', peerId))?.getSnapshot()?.sample;
    const rttMs = sample?.network.rttMs;
    const jitterMs = sample?.remoteInbound?.jitterMs;
    const lossPct = sample?.remoteInbound?.lossPct;
    if (rttMs == null || jitterMs == null || lossPct == null) return null;
    return { rttMs, jitterMs, loss: lossPct / 100 };
  }

  /** Navegador atrás da árvore: folha sem upload, que só avisa o que falhou ou ficou pronto. */
  private sendLeafTelemetry() {
    this.signal.send({
      type: 'peer-telemetry',
      rttMs: 0,
      jitterMs: 0,
      loss: 0,
      uploadKbps: 0,
      cpuPercent: 100,
      activeChildren: 0,
      isDesktop: false,
      isCurrentlyBroadcasting: this.localStream != null,
      activeRelayedStreams: 0,
      ...this.relayPathTelemetry(),
    });
  }

  /** Refaz o plano já, sem esperar o ciclo de 2 s: alguém entrou, falhou ou ficou pronto. */
  private scheduleReplan() {
    if (!relayTreePublishEnabled(this.relayTreeAllowed) || !isNativeStreamDesktop() || this.relayReplanTimer !== null) return;
    if (!nativeHostIsBroadcasting(this.nativeHost, this.localStream != null)) return;
    this.relayReplanTimer = window.setTimeout(() => {
      this.relayReplanTimer = null;
      void this.refreshRelayPlan();
    }, RELAY_REPLAN_DELAY_MS);
  }

  private async refreshRelayPlan() {
    if (!isNativeStreamDesktop()) {
      const inTree = [...this.relayPlans.values()].some((plan) => hopForPeer(plan, this.myPeerId));
      if (inTree) this.sendLeafTelemetry();
      return;
    }
    const load = await this.tauriInvoke<{ cpuPercent: number; uploadKbps: number; loopGapMs: number | null; isDesktop: boolean }>('get_local_system_load');
    const isActiveSharer = nativeHostIsBroadcasting(this.nativeHost, this.localStream != null);
    if (load) {
      this.signal.send({
        type: 'peer-telemetry',
        rttMs: 0,
        jitterMs: 0,
        loss: 0,
        uploadKbps: load.uploadKbps,
        cpuPercent: load.cpuPercent,
        ...(load.loopGapMs != null ? { loopGapMs: load.loopGapMs } : {}),
        activeChildren: Math.min(MAX_RELAY_CHILDREN, this.busyRelayNodes() || this.fanoutPcs.size),
        isDesktop: true,
        isCurrentlyBroadcasting: isActiveSharer,
        activeRelayedStreams: this.relayedStreamCount(),
        ...this.relayPathTelemetry(),
      });
    }
    if (!load) return;
    // Só o transmissor da live calcula telemetria de encaminhamento e publica relay-plan.
    if (!isActiveSharer) return;
    if (this.nativeHost) {
      await this.pushNativeHostViewerTelemetry();
    } else {
      for (const peerId of this.senderPeerIds()) {
        if (this.departedPeers.has(peerId)) continue;
        const measured = this.readPath(peerId);
        const announced = this.relayAnnouncements.get(peerId);
        const desktop = announced?.isDesktop === true || this.desktopPeers.has(peerId);
        if (!measured || !desktop) continue;
        await this.tauriInvoke('update_peer_telemetry', {
          telemetry: {
            peerId,
            rttMs: measured.rttMs,
            jitterMs: measured.jitterMs,
            loss: measured.loss,
            uploadKbps: announced?.uploadKbps ?? 0,
            cpuPercent: announced?.cpuPercent ?? 100,
            loopGapMs: announced?.loopGapMs,
            isDesktop: true,
            ...this.announcedLoadForMyPlan(peerId, announced),
            isDesktopRelayCapable: false,
            isCurrentlyBroadcasting: relayTakenElsewhere(announced, this.myPeerId),
          },
        });
      }
    }
    await this.publishRoutingPlan(false);
  }

  /**
   * O host nativo não tem RTCPeerConnection no navegador: o RTT vem do str0m
   * (`native_viewer_paths`) e, antes da primeira medida, de `pathForElection`.
   */
  private async pushNativeHostViewerTelemetry() {
    const reports = await this.tauriInvoke<{ peerId: string; rttMs: number | null; loss: number | null }[]>('native_viewer_paths') ?? [];
    const ids = new Set<string>();
    for (const peerId of this.relayAnnouncements.keys()) ids.add(peerId);
    for (const peerId of this.desktopPeers) ids.add(peerId);
    const viewers = [...ids]
      .filter((peerId) => peerId !== this.myPeerId && this.liveViewerIds.has(peerId) && this.fitsRelayTree(peerId) && !this.departedPeers.has(peerId))
      .sort((a, b) => a.localeCompare(b));
    for (let index = 0; index < viewers.length; index += 1) {
      const peerId = viewers[index];
      const announced = this.relayAnnouncements.get(peerId);
      const measured = pathForElection(peerId, reports, this.measuredPaths);
      const { uploadKbps, cpuPercent } = electionLoad(announced, relayQaMode());
      const load = this.announcedLoadForMyPlan(peerId, announced);
      await this.tauriInvoke('update_peer_telemetry', {
        telemetry: {
          peerId,
          rttMs: measured.rttMs,
          jitterMs: 2,
          loss: measured.loss,
          uploadKbps,
          cpuPercent,
          loopGapMs: announced?.loopGapMs,
          isDesktop: announced?.isDesktop === true || this.desktopPeers.has(peerId),
          ...load,
          hasVideo: viewerHoldsVideo(peerId, this.myPeerId, reports, announced && {
            relayVideoSharerIds: announced.relayVideoSharerIds,
            otherRelays: load.activeRelayedStreams,
          }),
          isDesktopRelayCapable: false,
          isCurrentlyBroadcasting: relayTakenElsewhere(announced, this.myPeerId),
        },
      });
    }
  }

  /**
   * Carga anunciada pelo peer sem o relay desta própria live: o plano não pode
   * penalizar quem ele mesmo escolheu como relay (ver `loadExcludingOwnRelay`).
   */
  private announcedLoadForMyPlan(
    peerId: string,
    announced: { activeChildren?: number; activeRelayedStreams?: number } | undefined,
  ) {
    return loadExcludingOwnRelay(
      {
        activeChildren: announced?.activeChildren ?? 0,
        activeRelayedStreams: announced?.activeRelayedStreams ?? 0,
      },
      peerId,
      this.relayPlan,
    );
  }

  /** Peer que era relay, filho ou pai na árvore atual. */
  private peerAffectsTree(peerId: string): boolean {
    const plan = this.relayPlan;
    if (!plan) return false;
    if (plan.primaryRelayId === peerId || plan.secondaryRelayId === peerId) return true;
    return (plan.hops ?? []).some((hop) => hop.peerId === peerId || hop.parentId === peerId);
  }

  /**
   * Saiu alguém da árvore: tira do motor e publica o plano novo agora,
   * sem esperar o tick de 2 s.
   */
  private replanAfterPeerLeft(peerId: string, affectsTree: boolean) {
    if (!nativeRelayEnabled() || (!this.localStream && !this.nativeHost)) return;
    void this.forgetAndPublish(peerId, affectsTree);
  }

  private async forgetAndPublish(peerId: string, affectsTree: boolean) {
    const removed = await this.tauriInvoke<boolean>('forget_routing_peer', { peerId });
    // Com transmissão ativa, a saída republica o plano na hora. O tick de 2 s
    // não é a primeira reação, mesmo quando o peer era folha da árvore.
    if (!affectsTree && removed !== true && !this.relayPlan) return;
    await this.publishRoutingPlan(true);
  }

  private async publishRoutingPlan(force: boolean) {
    if (!nativeHostIsBroadcasting(this.nativeHost, this.localStream != null)) return;
    // Só a captura nativa alimenta a árvore: ela repete o quadro com a tela parada e segura o
    // direto durante a troca. Pela captura do navegador havia corte ao formar o tronco.
    if (!this.nativeHost || !relayTreePublishEnabled(this.relayTreeAllowed)) return;
    const generation = ++this.planGeneration;
    const outOfLive = new Set(this.departedPeers);
    if (this.nativeHost) {
      for (const peerId of [...this.desktopPeers, ...this.relayAnnouncements.keys()]) {
        if (!this.liveViewerIds.has(peerId) || !this.fitsRelayTree(peerId)) outOfLive.add(peerId);
      }
    }
    for (const peerId of outOfLive) {
      await this.tauriInvoke('forget_routing_peer', { peerId });
    }
    if (generation !== this.planGeneration) return;
    const streamId = streamIdFor(this.myPeerId);
    const failedLinks = this.failedRelayLinks();
    const computed = await this.tauriInvoke<RelayPlan>('compute_routing_plan', {
      gamingMode: gamingModeForFrameRate(this.currentConfig.frameRate),
      localPeerId: this.myPeerId,
      localChildren: Math.min(
        MAX_RELAY_CHILDREN,
        this.nativeHost
          ? allowedDirectPeersFromHops(this.relayPlan, this.myPeerId).length
          : this.busyRelayNodes() || this.fanoutPcs.size,
      ),
      streamId,
      isCurrentlyBroadcasting: true,
      activeRelayedStreams: this.relayedStreamCount(),
      qaRelay: relayQaMode(),
      excludedLinks: this.failedRelayLinkPairs(),
    });
    if (!computed || generation !== this.planGeneration) return;
    // Plano B: quem anunciou que o relay não entregou vídeo recebe direto.
    const plan = planWithDirectFallback(computed, failedLinks, this.myPeerId);
    this.relayPlan = { ...plan, streamId, sharerId: this.myPeerId };
    this.rememberPlan(this.relayPlan);
    const state = await this.syncRelayPath();
    if (generation !== this.planGeneration) return;
    // O plano B mudou a árvore (pode até tê-la desmontado): os espectadores
    // precisam do plano novo para sair da espera pelo relay.
    // O host nativo publica sempre: um nó que ficou sem pai só volta por este plano.
    if (state === 'waiting' && !force && plan === computed && !this.nativeHost) return;
    const published = state === 'fallback' ? {
      primaryRelayId: null,
      secondaryRelayId: null,
      splitEvenOdd: false,
      canLocalNodeRelay: plan.canLocalNodeRelay,
    } : plan;
    if (state === 'fallback') this.relayPlan = { ...published, sharerId: this.myPeerId };
    this.signal.send({
      type: 'relay-plan',
      streamId,
      primaryRelayId: published.primaryRelayId,
      secondaryRelayId: published.secondaryRelayId,
      splitEvenOdd: published.splitEvenOdd,
      canLocalNodeRelay: published.canLocalNodeRelay,
      hops: plan.hops,
      webTreeSlots: this.nativeHost && relayTreePublishEnabled(this.relayTreeAllowed) ? computed.webTreeSlots ?? 0 : 0,
    });
  }

  /**
   * Answer/ICE `native-relay` são do `relay_node` quando falam da live de outra pessoa que
   * ele retransmite, mesmo com esta máquina transmitindo a dela. Os da live própria vão ao
   * encoder (`push_native_signal`).
   */
  private nativeRelayNodeOwnsSignal(msg: { type?: string; from: string; sharerId?: string }): boolean {
    const sharerId = typeof msg.sharerId === 'string' ? msg.sharerId : '';
    if (sharerId === this.myPeerId) return false;
    if (sharerId) {
      if (this.nativeRelaySharers.has(sharerId)) return true;
      // ICE de um pai cuja offer está guardada no Rust à espera do nó.
      return msg.type === 'ice-candidate' && this.relaySignalTarget({ from: msg.from, sharerId }) === 'node';
    }
    if (this.nativeHost) return false;
    if (this.nativeRelaySharers.has(msg.from)) return true;
    return this.nativeRelaySharers.size > 0;
  }

  /** Offer/answer/ICE da live nativa entram no str0m do host, sem PeerConnection no WebView. */
  private async pushNativeHostSignal(msg: ServerMessage) {
    const sinal = readSinal(msg as { sinal?: number });
    logSinal('webrtc-js', sinal, `→ push_native_signal type=${msg.type}${'purpose' in msg ? ` purpose=${String(msg.purpose)}` : ''}`);
    await this.tauriInvoke('push_native_signal', { message: JSON.stringify(stampSinal(msg as Record<string, unknown>)) });
  }

  /**
   * A imagem parou no próprio nó relay: desliga o nó e pede o direto. O `stop-watching` faz
   * quem transmite largar a sessão do nó; sem ele o pedido novo era ignorado por até 15 s.
   */
  private leaveOwnRelayNode() {
    for (const sharerId of [...this.nativeRelaySharers]) {
      const listeners = this.receiverStreamListeners.get(sharerId);
      this.stopReceiving(sharerId);
      // O nó próprio já falhou nesta live: não entrar nele de novo quando o direto conectar.
      this.ownNodeWatched.add(sharerId);
      if (listeners) this.receiverStreamListeners.set(sharerId, listeners);
      this.requestStream(sharerId);
    }
  }

  /** Com o mpv ligado, quem assiste pelo desktop recebe pelo próprio nó relay (só uma vez por live). */
  private watchThroughOwnNode(sharerId: string) {
    if (!liveMpvEnabled(isNativeStreamDesktop())) return;
    if (this.localStream || this.nativeHost) return;
    if (this.nativeRelaySharers.size > 0 || this.leftLives.has(sharerId)) return;
    if (this.ownNodeWatched.has(sharerId)) return;
    this.ownNodeWatched.add(sharerId);
    this.syncRelayNode(sharerId, sharerId, []).catch((reason) => {
      console.warn(`[WebRTC] nó relay próprio de ${sharerId} não abriu`, reason);
    });
  }

  /** Desliga o nó relay desta live. O estado some já, antes de o app nativo responder. */
  private async dropNativeRelayNode(sharerId: string) {
    this.nativeRelaySharers.delete(sharerId);
    this.relayNodeStarting.delete(sharerId);
    this.relayNodeActiveParent.delete(sharerId);
    this.relayHostAskedAt.delete(sharerId);
    this.relayRescueAt.delete(sharerId);
    this.nativeRelayConfig.delete(sharerId);
    if (this.pendingRelaySwitch.get(sharerId) === NATIVE_RELAY_LOCAL_VIEWER) {
      this.pendingRelaySwitch.delete(sharerId);
      this.dropHeldRelay(sharerId);
    }
    await this.tauriInvoke('stop_native_relay_node', { sharerId });
  }

  private async forwardNativeRelaySignal(msg: ServerMessage & { type: string }) {
    const sinal = readSinal(msg as { sinal?: number });
    const payload = stampSinal({
      ...msg,
      sharerId: ('sharerId' in msg && msg.sharerId) || undefined,
    } as Record<string, unknown>);
    logSinal('webrtc-js', sinal || readSinal(payload), `→ push_native_relay_signal type=${msg.type}`);
    await this.tauriInvoke('push_native_relay_signal', { message: JSON.stringify(payload) });
  }

  private async handleRelayPlan(msg: Extract<ServerMessage, { type: 'relay-plan' }>) {
    const sharerId = msg.from;
    const hops = msg.hops ?? [];
    const incoming: RelayPlan = {
      streamId: msg.streamId ?? streamIdFor(sharerId),
      primaryRelayId: msg.primaryRelayId,
      secondaryRelayId: msg.secondaryRelayId,
      splitEvenOdd: msg.splitEvenOdd,
      canLocalNodeRelay: msg.canLocalNodeRelay,
      sharerId,
      hops,
    };
    this.rememberPlan(incoming);
    // Plano calculado antes de quem transmite saber que esta pessoa saiu da live.
    if (this.leftLives.has(sharerId)) return;
    const viewerOnly = !this.localStream && !this.nativeHost;
    if (viewerOnly) {
      this.relayPlan = incoming;
      setRelayTopology(incoming, !!incoming.primaryRelayId);
    }
    if (EXPERIMENTAL_RELAY_ENABLED) {
      if (incoming.primaryRelayId === this.myPeerId || incoming.secondaryRelayId === this.myPeerId) {
        this.openFanouts(incoming);
      }
    }

    const myHop = hops.find((hop) => hop.peerId === this.myPeerId);
    // Plano B: se o relay já falhou para esta live, este espectador fica no
    // envio direto até quem transmite publicar o plano corrigido.
    const relayBypassed = !!myHop && this.relayCooldowns.active(sharerId, myHop.parentId, Date.now());
    const behindRelayHop = !!myHop && myHop.parentId !== sharerId;
    const childPeerIds = hops
      .filter((hop) => hop.parentId === this.myPeerId)
      .map((hop) => hop.peerId)
      .sort((a, b) => a.localeCompare(b))
      .slice(0, MAX_RELAY_CHILDREN);

    // Todo desktop atrás de outro (ou com filhos) assiste pelo próprio nó: trocar de pai ou
    // ganhar filhos depois não mexe na tela. Só há um nó por máquina, o da primeira live.
    const hasNode = this.nativeRelaySharers.has(sharerId);
    const canRunNode = isNativeStreamDesktop() && (hasNode || this.nativeRelaySharers.size === 0);
    if (canRunNode && (hasNode || (!!myHop && !relayBypassed && (behindRelayHop || childPeerIds.length > 0)))) {
      this.clearRelayPathDeadline(sharerId);
      // Plano calculado antes de quem transmite saber que este pai falhou: o nó fica como está.
      const current = relayNodeParent(this.nativeRelayConfig.get(sharerId));
      await this.syncRelayNode(sharerId, relayBypassed && current ? current : myHop?.parentId ?? sharerId, childPeerIds);
    } else if (behindRelayHop && !relayBypassed) {
      this.armRelayPathDeadline(sharerId, myHop!.parentId);
      const parentId = myHop!.parentId;
      if (this.directReturn.delete(sharerId)) {
        this.heldDirectVideo.delete(sharerId);
        // O plano voltou ao pai que ainda está na tela: o direto não é mais preciso.
        if (this.relayActiveParent.get(sharerId) === parentId) {
          const listeners = this.receiverStreamListeners.get(sharerId);
          this.closeLink('receiver', sharerId);
          if (listeners) this.receiverStreamListeners.set(sharerId, listeners);
          this.announceRelayReady(sharerId, parentId);
        }
      }
      // O plano trocou o pai em teste: o elo com ele não serve mais.
      const pendingParent = this.pendingRelaySwitch.get(sharerId);
      if (pendingParent && pendingParent !== parentId) {
        this.closeLink('receiver', pendingParent);
        this.pendingRelaySwitch.delete(sharerId);
        this.dropHeldRelay(sharerId);
      }
      const hostKey = linkKey('receiver', sharerId);
      if (this.relayActiveParent.get(sharerId) === parentId) {
        // Já assiste por este pai.
      } else if (
        this.relaySourceHealthy(sharerId)
        || this.directIsOpening(sharerId)
      ) {
        // Direto ainda abrindo também conta: fechá-lo aqui atrasava o primeiro vídeo.
        // Troca sem corte: o direto (ou o pai atual) segue na tela até o novo pai entregar.
        this.pendingRelaySwitch.set(sharerId, parentId);
        // O "pronto" era do pai anterior: não vale para este.
        this.relayReadySharers.delete(sharerId);
      } else {
        if (this.connections.has(hostKey)) this.closeLink('receiver', sharerId);
        this.receiverStallAnnounced.delete(hostKey);
        this.clearReceiverStallGuard(hostKey);
        this.awaitingRelayParentOffer.add(sharerId);
      }
    } else if (
      !this.nativeRelaySharers.has(sharerId)
      && this.relayActiveParent.has(sharerId)
      && this.relayPathDelivering(sharerId, this.relayActiveParent.get(sharerId)!)
    ) {
      // Volta ao direto: pede o direto com o relay ainda na tela. O plano chega a cada
      // 2 s, então um pedido perdido é refeito aqui.
      const parentId = this.relayActiveParent.get(sharerId)!;
      const pendingParent = this.pendingRelaySwitch.get(sharerId);
      if (pendingParent) {
        this.pendingRelaySwitch.delete(sharerId);
        this.dropHeldRelay(sharerId);
        if (pendingParent !== parentId) this.closeLink('receiver', pendingParent);
      }
      this.relayReadySharers.delete(sharerId);
      this.awaitingRelayParentOffer.delete(sharerId);
      if (!this.directReturn.has(sharerId)) {
        this.directReturn.set(sharerId, parentId);
        console.log(`[WebRTC] plano tirou ${sharerId} do relay ${parentId}: abrindo o direto antes de largar`);
      }
      this.completeDirectReturn(sharerId);
      const directState = this.connections.get(linkKey('receiver', sharerId))?.connectionState;
      if (this.directReturn.has(sharerId) && directState !== 'connected' && !this.directIsOpening(sharerId)) {
        this.requestStream(sharerId);
      }
      if (viewerOnly && !incoming.primaryRelayId) setRelayTopology(null, false);
    } else {
      this.clearRelayPathDeadline(sharerId);
      // Quem era nó relay desta live assistia por ele (loopback do relay_node):
      // ao desligar o nó, a live direta tem de ser pedida na hora.
      const wasRelaying = this.nativeRelaySharers.has(sharerId);
      const relayParent = this.pendingRelaySwitch.get(sharerId) ?? this.relayActiveParent.get(sharerId);
      if (relayParent && !childPeerIds.length) {
        this.closeLink('receiver', relayParent);
      }
      this.forgetRelaySwitch(sharerId);
      this.relayReadySharers.delete(sharerId);
      if (wasRelaying) {
        await this.dropNativeRelayNode(sharerId);
      }
      this.awaitingRelayParentOffer.delete(sharerId);
      if (viewerOnly) {
        if (!incoming.primaryRelayId) setRelayTopology(null, false);
        // Este espectador não está atrás de um hop de relay (sem hop no plano
        // ou filho direto do sharer): o caminho também é direto, mesmo que o
        // plano tenha relay para outras pessoas. Nunca fechar uma conexão
        // saudável aqui: o plano pode chegar em rajada e o `closeLink` +
        // `requestStream` em loop abria PC até o navegador estourar.
        const current = this.connections.get(linkKey('receiver', sharerId));
        const linkHealthy =
          !!current && (current.connectionState === 'connected' || current.connectionState === 'connecting');
        // Só pede a live se alguém está realmente assistindo (receiver aberto).
        const receiverOpen = this.receiverStreamListeners.has(sharerId) || !!relayParent;
        if (!linkHealthy && (receiverOpen || wasRelaying)) this.requestStream(sharerId);
      }
    }

    const relaying = childPeerIds.length > 0;
    const behindRelay = behindRelayHop && !relayBypassed;
    const desktopNativeRelayNode =
      isNativeStreamDesktop() &&
      nativeRelayEnabled() &&
      viewerOnly &&
      (relaying || behindRelay);
    if (desktopNativeRelayNode) {
      setRelayTopology(incoming, !!incoming.primaryRelayId);
    } else if (behindRelay && viewerOnly) {
      setRelayTopology(incoming, true);
    }
  }

  /** Abre o nó relay desta live ou muda o pai e os filhos dele. */
  private async syncRelayNode(sharerId: string, parentId: string, childPeerIds: string[]) {
    const starting = !this.nativeRelaySharers.has(sharerId);
    // O host só atende o nó depois de o direto conectar. O plano volta a cada 2 s.
    if (starting && parentId === sharerId && this.directIsOpening(sharerId)) return;
    const sig = `${parentId}|${childPeerIds.join(',')}`;
    const before = this.nativeRelayConfig.get(sharerId);
    if (!starting && before === sig) return;
    const newParent = starting || relayNodeParent(before) !== parentId;
    if (starting) this.relayNodeStarting.add(sharerId);
    this.nativeRelaySharers.add(sharerId);
    this.nativeRelayConfig.set(sharerId, sig);
    this.awaitingRelayParentOffer.delete(sharerId);
    if (newParent) this.relayReadySharers.delete(sharerId);
    logSinal('webrtc-js', 0, `sync_native_relay_node sharer=${sharerId} pai=${parentId}`);
    await this.tauriInvoke('sync_native_relay_node', { sharerId, parentId, childPeerIds, localPeerId: this.myPeerId });
    // Um pai de relay oferece sozinho; o host espera o pedido.
    if (newParent && parentId === sharerId) this.requestStream(sharerId);
  }

  /** Os mesmos pares como objetos (ids podem conter qualquer caractere). */
  private failedRelayLinkPairs(): { peerId: string; parentId: string }[] {
    const pairs: { peerId: string; parentId: string }[] = [];
    for (const [peerId, announced] of this.relayAnnouncements) {
      if (this.departedPeers.has(peerId)) continue;
      for (const link of announced.relayFailedLinks) {
        if (link.sharerId === this.myPeerId) pairs.push({ peerId, parentId: link.parentId });
      }
    }
    return pairs;
  }

  /** Pares (filho, pai) que falharam no relay da minha live. */
  private failedRelayLinks(): Set<string> {
    const present = [...this.relayAnnouncements].filter(([peerId]) => !this.departedPeers.has(peerId));
    return failedLinksForSharer(present, this.myPeerId);
  }

  /**
   * O espectador anunciou na telemetria que o relay da minha live já entrega.
   * O aviso só existe nesta máquina para o host nativo: repassa uma vez por par,
   * e o host corta o envio direto que segurava durante a troca.
   */
  private forwardRelayReadyToNativeHost(peerId: string, ready: { sharerId: string; parentId: string }[] | undefined) {
    if (!this.nativeHost) return;
    const parentId = hopForPeer(this.relayPlan, peerId)?.parentId;
    if (!parentId || !relayReadyThrough(ready, this.myPeerId, parentId)) {
      // Deixou de estar pronto: quando voltar, mesmo que pelo mesmo pai, o aviso vale outra vez.
      // Sem isto o host ficava preso à sessão que o espectador já tinha fechado.
      for (const token of [...this.relayReadyForwarded]) {
        if (token.startsWith(`${peerId}|`)) this.relayReadyForwarded.delete(token);
      }
      return;
    }
    // Vale também para o tronco (pai = esta máquina): o host fecha a conexão antiga da tela.
    const token = relayLinkId(peerId, parentId);
    if (this.relayReadyForwarded.has(token)) return;
    this.relayReadyForwarded.add(token);
    console.log(`[WebRTC] relay de ${peerId} via ${parentId} pronto: avisando o host`);
    void this.tauriInvoke('push_native_signal', {
      message: JSON.stringify({ type: 'relay-path-ready', peerId }),
    });
  }

  /**
   * Atrás de um relay, o vídeo tem de começar no prazo de `relayStartLimit`.
   * Entre redes diferentes (NAT, sem TURN) o elo relay → filho pode nunca
   * fechar o ICE; sem este prazo o espectador esperava o pai para sempre.
   */
  private armRelayPathDeadline(sharerId: string, parentId: string) {
    const token = `${sharerId}|${parentId}`;
    if (this.relayPathDeadlines.get(sharerId)?.token === token) return;
    this.clearRelayPathDeadline(sharerId);
    const since = Date.now();
    const check = () => {
      if (this.relayPathDeadlines.get(sharerId)?.token !== token) return;
      const flowing = this.relayFramesFlow(linkKey('receiver', parentId));
      if (!flowing && Date.now() - since < relayStartLimit(this.screenCovered(sharerId, parentId))) {
        this.relayPathDeadlines.set(sharerId, { token, timer: window.setTimeout(check, RELAY_WATCH_MS) });
        return;
      }
      this.relayPathDeadlines.delete(sharerId);
      // Começou: daqui em diante quem vigia é `watchRelayPaths`.
      if (!flowing) this.failRelayPath(sharerId, parentId);
    };
    this.relayPathDeadlines.set(sharerId, { token, timer: window.setTimeout(check, relayStartLimit(false)) });
  }

  private clearRelayPathDeadline(sharerId: string) {
    const armed = this.relayPathDeadlines.get(sharerId);
    if (armed) window.clearTimeout(armed.timer);
    this.relayPathDeadlines.delete(sharerId);
  }

  /** Vídeo vivo e destravado chegando pelo relay (pai remoto ou loopback do relay_node). */
  private relayPathDelivering(sharerId: string, parentId: string): boolean {
    const keys = this.nativeRelaySharers.has(sharerId)
      ? [linkKey('receiver', NATIVE_RELAY_LOCAL_VIEWER)]
      : [linkKey('receiver', parentId)];
    return keys.some((key) => {
      const pc = this.connections.get(key);
      if (!pc || pc.connectionState !== 'connected') return false;
      const track = pc.getReceivers().find((receiver) => receiver.track?.kind === 'video')?.track;
      return !!track && track.readyState === 'live' && !track.muted;
    });
  }

  /**
   * O relay não entregou: anuncia na telemetria (quem transmite me põe direto
   * no próximo plano), para de esperar o pai e já pede a live direta.
   */
  private failRelayPath(sharerId: string, parentId: string, reason: 'prazo' | 'caiu' | 'saiu' | 'mudo' = 'prazo') {
    const why = reason === 'prazo'
      ? 'não entregou vídeo no prazo'
      : { caiu: 'perdeu o elo', mudo: 'parou de entregar vídeo', saiu: 'saiu da sala' }[reason];
    console.log(`[WebRTC] relay de ${sharerId} via ${parentId} ${why}: voltando ao envio direto`);
    // Quem saiu da sala não é um par ruim: não ocupa a lista de falhas. Nem o elo que
    // cai quando o plano já o tinha tirado (o pai parou de assistir).
    if (reason !== 'saiu' && !this.directReturn.has(sharerId)) {
      this.relayCooldowns.add(sharerId, parentId, Date.now());
    }
    const wasShowingRelay = this.relayActiveParent.get(sharerId) === parentId;
    const heldDirect = this.heldDirectVideo.get(sharerId);
    if (this.pendingRelaySwitch.get(sharerId) === parentId) {
      this.pendingRelaySwitch.delete(sharerId);
      this.dropHeldRelay(sharerId);
      this.clearRelayPathDeadline(sharerId);
    }
    if (wasShowingRelay) {
      this.forgetRelaySwitch(sharerId);
      this.clearRelayPathDeadline(sharerId);
      this.relayReadySharers.delete(sharerId);
    }
    this.awaitingRelayParentOffer.delete(sharerId);
    if (!this.nativeRelaySharers.has(sharerId)) {
      // Preserva os ouvintes do player: a live continua, só muda a rota.
      const listeners = this.receiverStreamListeners.get(sharerId);
      this.closeLink('receiver', parentId);
      if (listeners) this.receiverStreamListeners.set(sharerId, listeners);
      if (wasShowingRelay) {
        // O pai estava na tela: o direto (se ainda aberto) volta a ela; senão, pede.
        if (!this.republishDirect(sharerId)) {
          if (heldDirect && this.connections.has(heldDirect.key)) {
            this.publishReceiverVideo(sharerId, heldDirect.key, heldDirect.track, heldDirect.carried);
          } else if (reason === 'saiu') {
            this.requestStream(sharerId);
          }
          this.requestDirectUntilHealthy(sharerId, 0);
        }
      } else if (!this.relaySourceHealthy(sharerId)) {
        this.requestDirectUntilHealthy(sharerId, 0);
      }
    }
    void this.refreshRelayPlan();
  }

  private requestDirectUntilHealthy(sharerId: string, attempt: number) {
    if (this.leftLives.has(sharerId)) return;
    // A árvore já deu outro pai, ou as tentativas acabaram.
    if (this.relayActiveParent.has(sharerId) || attempt >= RELAY_DIRECT_RETRY_MAX) return;
    const current = this.connections.get(linkKey('receiver', sharerId));
    if (current?.connectionState === 'connected') return;
    if (current?.connectionState !== 'connecting') this.requestStream(sharerId);
    window.setTimeout(() => this.requestDirectUntilHealthy(sharerId, attempt + 1), RELAY_DIRECT_RETRY_MS);
  }

  private async applyNativeHostRelayTree(plan: RelayPlan) {
    const allowed = allowedDirectPeersFromHops(plan, this.myPeerId);
    const hasTree = !!plan.primaryRelayId;
    const pendingDisconnects = hasTree
      ? (plan.hops ?? [])
          .filter((hop) => hop.parentId !== this.myPeerId && hop.peerId.length > 0)
          .map((hop) => ({ peerId: hop.peerId, relayParentId: hop.parentId }))
      : [];
    await this.tauriInvoke('push_native_signal', {
      message: JSON.stringify({
        type: 'update-relay-tree',
        allowedDirectPeers: hasTree ? allowed : null,
        pendingDisconnects,
      }),
    });
    if (plan.primaryRelayId) setRelayTopology(plan, true);
    else setRelayTopology(null, false);
  }

  private async syncRelayPath(): Promise<'active' | 'fallback' | 'waiting'> {
    if (!nativeRelayEnabled()) return 'waiting';
    if (this.nativeHost) {
      // `relayPlan` pode ser o de outra live que esta pessoa assistia.
      const plan = this.relayPlan?.sharerId === this.myPeerId && relayTreePublishEnabled(this.relayTreeAllowed) ? this.relayPlan : null;
      if (plan) await this.applyNativeHostRelayTree(plan);
      return plan?.primaryRelayId ? 'active' : 'waiting';
    }
    const plan = this.relayPlan;
    const targets = relayTargetIds(plan);
    let active = false;
    let apiMissing = false;
    for (const peerId of targets) {
      const pc = this.connections.get(linkKey('sender', peerId));
      const sender = pc?.getSenders().find((item) => item.track?.kind === 'video');
      if (!sender) continue;
      if (!supportsEncodedStreams(sender)) {
        apiMissing = true;
        continue;
      }
      if (!this.relayPumps.has(peerId)) {
        const pump = startEncodedPump(sender, (frame) => this.sendEncodedFrame(peerId, frame), true);
        if (pump) this.relayPumps.set(peerId, pump);
      }
      if (this.relayPumps.has(peerId)) active = true;
    }
    if (active && plan?.primaryRelayId) {
      setRelayTopology(plan, true);
      this.applyUplinkCaps();
      if (plan.primaryRelayId === this.myPeerId || plan.secondaryRelayId === this.myPeerId) {
        this.openFanouts(plan);
      }
      return 'active';
    }
    this.applyUplinkCaps();
    if (targets.length > 0 && apiMissing) {
      setRelayTopology(null, false);
      return 'fallback';
    }
    return 'waiting';
  }

  private sendEncodedFrame(peerId: string, frame: EncodedFrame) {
    const seq = this.relaySeq;
    this.relaySeq = (this.relaySeq + 1) & 0xffff;
    if (!isNativeStreamDesktop()) {
      this.dispatchPackets(peerId, packetizeEncodedFrame(frame, seq, 1));
      return;
    }
    void this.enqueueRelay(async () => {
      const sent = await this.relayFrameThroughRust(peerId, frame, seq);
      if (!sent) this.dispatchPackets(peerId, packetizeEncodedFrame(frame, seq, 1));
    });
  }

  private enqueueRelay(job: () => Promise<void>) {
    this.relayIpc = this.relayIpc.then(job, job);
  }

  private async relayFrameThroughRust(peerId: string, frame: EncodedFrame, seq: number): Promise<boolean> {
    const payload = new Uint8Array(frame.data);
    const fragmented = await this.tauriInvoke<{ packetsBase64: string[] }>('fragment_encoded_frame', {
      mediaType: 1,
      flags: frame.type === 'key' ? 1 : 0,
      seqNumber: seq,
      timestamp: Math.floor((frame.timestamp ?? 0) / 1000) >>> 0,
      streamId: 1,
      payloadBase64: bytesToBase64(payload),
    });
    if (!fragmented?.packetsBase64.length) return false;
    const gamingMode = gamingModeForFrameRate(this.currentConfig.frameRate);
    const ready: Uint8Array[] = [];
    for (const packetBase64 of fragmented.packetsBase64) {
      const ingested = await this.tauriInvoke<RustPacketBatch>('ingest_p2p_packet', {
        streamId: 1,
        gamingMode,
        packetBase64,
      });
      if (!ingested) return false;
      if (ingested.requestPli) this.requestRelayKeyframe();
      ready.push(...await this.packetsForRustFrames(ingested.frames));
    }
    const drained = await this.tauriInvoke<RustPacketBatch>('drain_ready_frames', { streamId: 1 });
    if (!drained) return false;
    if (drained.requestPli) this.requestRelayKeyframe();
    ready.push(...await this.packetsForRustFrames(drained.frames));
    if (ready.length) this.dispatchPackets(peerId, ready);
    return true;
  }

  private async packetsForRustFrames(frames: RustBufferedFrame[]): Promise<Uint8Array[]> {
    const packets: Uint8Array[] = [];
    for (const frame of frames) {
      const fragmented = await this.tauriInvoke<{ packetsBase64: string[] }>('fragment_encoded_frame', {
        mediaType: frame.mediaType,
        flags: frame.keyframe ? 1 : 0,
        seqNumber: frame.seqNumber,
        timestamp: frame.timestamp,
        streamId: frame.streamId,
        payloadBase64: frame.payloadBase64,
      });
      if (!fragmented) continue;
      for (const packet of fragmented.packetsBase64) packets.push(base64ToBytes(packet));
    }
    return packets;
  }

  private dispatchPackets(peerId: string, packets: Uint8Array[]) {
    const channel = this.relayChannels.get(peerId);
    if (!channel || channel.readyState !== 'open' || channel.bufferedAmount > 2_000_000) return;
    for (const packet of packets) {
      const bytes = new ArrayBuffer(packet.byteLength);
      new Uint8Array(bytes).set(packet);
      channel.send(bytes);
    }
  }

  private stopRelayPump(peerId: string) {
    this.relayPumps.get(peerId)?.stop();
    this.relayPumps.delete(peerId);
  }

  private openRelayChannel(pc: RTCPeerConnection, peerId: string) {
    try {
      const channel = pc.createDataChannel(RELAY_CHANNEL_LABEL, RELAY_CHANNEL_OPTIONS);
      this.bindRelayChannel(peerId, channel);
    } catch {
      // Sem datachannel o vídeo continua no RTP direto.
    }
  }

  private bindRelayChannel(peerId: string, channel: RTCDataChannel) {
    channel.binaryType = 'arraybuffer';
    channel.onmessage = (event) => this.onRelayPacket(peerId, event.data);
    this.relayChannels.set(peerId, channel);
  }

  private onRelayPacket(fromPeerId: string, data: unknown) {
    if (typeof data === 'string') {
      this.onRelayControl(data);
      return;
    }
    if (!(data instanceof ArrayBuffer)) return;
    if (!isNativeStreamDesktop()) {
      this.forwardRelayBytes(fromPeerId, new Uint8Array(data));
      return;
    }
    const packet = new Uint8Array(data);
    void this.enqueueRelay(() => this.ingestAndForward(fromPeerId, packet));
  }

  private async ingestAndForward(fromPeerId: string, packet: Uint8Array) {
    const gamingMode = gamingModeForFrameRate(this.currentConfig.frameRate);
    const ingested = await this.tauriInvoke<RustPacketBatch>('ingest_p2p_packet', {
      streamId: 2,
      gamingMode,
      packetBase64: bytesToBase64(packet),
    });
    if (!ingested) {
      this.forwardRelayBytes(fromPeerId, packet);
      return;
    }
    if (ingested.requestPli) this.requestRelayKeyframe();
    await this.forwardRustFrames(fromPeerId, ingested.frames);
    const drained = await this.tauriInvoke<RustPacketBatch>('drain_ready_frames', { streamId: 2 });
    if (drained?.requestPli) this.requestRelayKeyframe();
    if (drained) await this.forwardRustFrames(fromPeerId, drained.frames);
  }

  private async forwardRustFrames(fromPeerId: string, frames: RustBufferedFrame[]) {
    const packets = await this.packetsForRustFrames(frames);
    for (const packet of packets) this.forwardRelayBytes(fromPeerId, packet);
  }

  private rememberPlan(plan: RelayPlan) {
    const streamId = plan.streamId ?? (plan.sharerId ? streamIdFor(plan.sharerId) : 0);
    this.relayPlans.set(streamId, { ...plan, streamId });
  }

  /** Nós relay com filhos. O que só alimenta a própria tela não é carga de relay. */
  private busyRelayNodes(): number {
    return [...this.nativeRelayConfig.values()].filter((sig) => !sig.endsWith('|')).length;
  }

  /** Streams de outras pessoas que esta máquina já retransmite. */
  private relayedStreamCount(): number {
    if (this.nativeRelaySharers.size > 0) return Math.min(255, this.busyRelayNodes());
    let count = 0;
    for (const plan of this.relayPlans.values()) {
      if (!plan.sharerId || plan.sharerId === this.myPeerId) continue;
      if (plan.primaryRelayId === this.myPeerId || plan.secondaryRelayId === this.myPeerId) count += 1;
    }
    return Math.min(255, count);
  }

  private planForSharer(sharerId: string): RelayPlan | null {
    for (const plan of this.relayPlans.values()) {
      if (plan.sharerId === sharerId) return plan;
    }
    return this.relayPlan?.sharerId === sharerId ? this.relayPlan : null;
  }

  private forwardRelayBytes(fromPeerId: string, packet: Uint8Array) {
    const plan = this.planForSharer(fromPeerId);
    if (!plan?.sharerId || plan.sharerId !== fromPeerId) return;
    if (plan.primaryRelayId !== this.myPeerId && plan.secondaryRelayId !== this.myPeerId) return;
    const children = viewersForRelay(this.myPeerId, plan, [...this.desktopPeers], plan.sharerId);
    for (const childId of children) {
      const channel = this.relayChannels.get(childId);
      if (!channel || channel.readyState !== 'open' || channel.bufferedAmount > 2_000_000) continue;
      const bytes = new ArrayBuffer(packet.byteLength);
      new Uint8Array(bytes).set(packet);
      channel.send(bytes);
    }
  }

  private onRelayControl(data: string) {
    let parsed: { type?: string } | null = null;
    try {
      parsed = JSON.parse(data) as { type?: string };
    } catch {
      return;
    }
    if (parsed?.type !== 'pli') return;
    this.requestRelayKeyframe();
  }

  private requestRelayKeyframe() {
    for (const peerId of relayTargetIds(this.relayPlan)) {
      const sender = this.connections.get(linkKey('sender', peerId))?.getSenders().find((item) => item.track?.kind === 'video');
      const keyframe = sender as (RTCRtpSender & { generateKeyFrame?: () => Promise<void> }) | undefined;
      void keyframe?.generateKeyFrame?.();
    }
  }

  private openFanouts(plan: RelayPlan) {
    const sharerId = plan.sharerId ?? '';
    const children = viewersForRelay(this.myPeerId, plan, [...this.desktopPeers], sharerId);
    for (const childId of children) {
      if (this.connections.has(linkKey('sender', childId))) continue;
      if (this.fanoutPcs.has(childId)) continue;
      this.openFanout(childId);
    }
  }

  private openFanout(childId: string) {
    void this.readyIceConfig().then((ice) => {
      const pc = new RTCPeerConnection(ice);
      this.fanoutPcs.set(childId, pc);
      this.openRelayChannel(pc, childId);
      pc.onicecandidate = (event) => {
        if (!event.candidate) return;
        this.signal.send({
          type: 'ice-candidate',
          to: childId,
          candidate: event.candidate.toJSON(),
          linkRole: 'relay',
        });
      };
      void pc.createOffer().then(async (offer) => {
        await pc.setLocalDescription(offer);
        if (!pc.localDescription) return;
        this.signal.send({ type: 'offer', to: childId, sdp: pc.localDescription, purpose: 'relay-fanout' });
      }).catch(() => {
        this.closeFanout(childId);
      });
    });
  }

  private async acceptRelayOffer(fromId: string, sdp: RTCSessionDescriptionInit) {
    this.closeFanout(fromId);
    const ice = await this.readyIceConfig();
    const pc = new RTCPeerConnection(ice);
    this.fanoutPcs.set(fromId, pc);
    pc.ondatachannel = (event) => {
      if (event.channel.label === RELAY_CHANNEL_LABEL) this.bindRelayChannel(fromId, event.channel);
    };
    pc.onicecandidate = (event) => {
      if (!event.candidate) return;
      this.signal.send({
        type: 'ice-candidate',
        to: fromId,
        candidate: event.candidate.toJSON(),
        linkRole: 'relay',
      });
    };
    await pc.setRemoteDescription(new RTCSessionDescription(sdp));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    if (!pc.localDescription) return;
    this.signal.send({ type: 'answer', to: fromId, sdp: pc.localDescription, purpose: 'relay-fanout' });
  }

  private async acceptRelayAnswer(fromId: string, sdp: RTCSessionDescriptionInit) {
    const pc = this.fanoutPcs.get(fromId);
    if (!pc) return;
    await pc.setRemoteDescription(new RTCSessionDescription(sdp));
  }

  private async addRelayIce(fromId: string, candidate: RTCIceCandidateInit) {
    const pc = this.fanoutPcs.get(fromId);
    if (!pc) return;
    try {
      await pc.addIceCandidate(new RTCIceCandidate(candidate));
    } catch {
      // O fanout pode ter fechado. A mídia direta não depende deste candidato.
    }
  }

  private closeFanout(peerId: string) {
    const pc = this.fanoutPcs.get(peerId);
    this.fanoutPcs.delete(peerId);
    pc?.close();
  }

  private closeFanouts() {
    for (const peerId of [...this.fanoutPcs.keys()]) this.closeFanout(peerId);
    for (const peerId of [...this.relayPumps.keys()]) this.stopRelayPump(peerId);
    setRelayTopology(null, false);
  }
}

interface RustBufferedFrame {
  seqNumber: number;
  timestamp: number;
  streamId: number;
  mediaType: number;
  keyframe: boolean;
  payloadBase64: string;
}

interface RustPacketBatch {
  frames: RustBufferedFrame[];
  requestPli: boolean;
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunk = new Array<number>(0x8000);
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += chunk.length) {
    const size = Math.min(chunk.length, bytes.length - offset);
    for (let i = 0; i < size; i += 1) chunk[i] = bytes[offset + i];
    binary += String.fromCharCode(...chunk.slice(0, size));
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** O lib DOM daqui não declara `minBitrate`; o Chromium aplica o campo. */
function writeEncodingBitrate(encoding: RTCRtpEncodingParameters, maxBitrate: number) {
  encoding.maxBitrate = maxBitrate;
  (encoding as RTCRtpEncodingParameters & { minBitrate: number }).minBitrate = senderMinBitrate(maxBitrate);
}

function snapshotToConnectionStats(snapshot: DiagnosticsSnapshot): ConnectionStats {
  const sample = snapshot.sample;
  const sender = sample.role === 'sender';
  const fps = sender
    ? (sample.outbound?.encodedFps ?? sample.outbound?.reportedFps ?? null)
    : (sample.inbound?.decodedFps ?? sample.inbound?.reportedFps ?? null);
  const width = sender
    ? (sample.outbound?.frameWidth ?? sample.outbound?.sourceWidth ?? null)
    : (sample.inbound?.frameWidth ?? null);
  const height = sender
    ? (sample.outbound?.frameHeight ?? sample.outbound?.sourceHeight ?? null)
    : (sample.inbound?.frameHeight ?? null);
  return {
    role: sample.role,
    videoCodec: sample.videoCodec ?? '—',
    audioCodec: sample.audioCodec ?? '—',
    videoBitrate: sender ? (sample.outbound?.bitrate ?? null) : (sample.inbound?.bitrate ?? null),
    audioBitrate: sample.audioBitrate,
    fps,
    width,
    height,
    packetLoss: sender ? (sample.remoteInbound?.packetsLost ?? null) : (sample.inbound?.packetsLost ?? null),
    packetLossRate: sender ? (sample.remoteInbound?.lossPct ?? null) : (sample.inbound?.lossPct ?? null),
    roundTripTime: sample.network.rttMs,
    hasAudio: sample.hasAudio,
    jitter: sender ? (sample.remoteInbound?.jitterMs ?? null) : (sample.inbound?.jitterMs ?? null),
    timestamp: sample.timestamp,
    adaptiveState: snapshot.adaptiveState ?? undefined,
  };
}
