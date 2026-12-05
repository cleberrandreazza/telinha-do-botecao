/** Papel desta extremidade. Cada navegador só vê as próprias estatísticas. */
export type EndpointRole = 'sender' | 'receiver';

export type DiagnosisState = 'NORMAL' | 'ATENÇÃO' | 'CRÍTICO' | 'INDETERMINADO';

export type DiagnosisCategory =
  | 'CAPTURA/CODIFICAÇÃO'
  | 'REDE/TRANSPORTE'
  | 'RECEPÇÃO'
  | 'DECODIFICAÇÃO'
  | 'REPRODUÇÃO'
  | 'ESCALA'
  | 'NENHUMA';

export type DiagnosisConfidence = 'baixo' | 'médio' | 'alto';

export type EventSeverity = 'info' | 'atenção' | 'crítico';

export type IceRoute = 'direct' | 'relay' | 'unknown';

export type IceSelectionSource = 'transport' | 'selected' | 'nominated' | 'none';

export type PlaybackApi = 'rvfc' | 'playback-quality' | 'none';

/**
 * Por que a reprodução deste intervalo não parece contínua.
 * `hidden` e `paused` não são congelamento da transmissão.
 * `irregular-media-time` com um único intervalo não dispara alerta crítico.
 */
export type PlaybackStall =
  | 'none'
  | 'hidden'
  | 'paused'
  | 'no-callbacks'
  | 'dropped-frames'
  | 'irregular-media-time'
  | 'composition-delay'
  | 'measurement-unavailable';

/** Último callback de requestVideoFrameCallback neste intervalo. Não prova que o quadro foi pintado. */
export interface CompositorFrameInfo {
  presentedFrames: number | null;
  mediaTime: number | null;
  expectedDisplayTime: number | null;
  presentationTime: number | null;
  processingDuration: number | null;
  callbackTime: number | null;
  wallTime: number | null;
}

/**
 * null = métrica não suportada ou ainda sem intervalo válido.
 * 0 = medição real de zero. Nunca substituir 0 pelo FPS configurado.
 */
export interface Diagnosis {
  category: DiagnosisCategory;
  state: DiagnosisState;
  reason: string;
  evidence: { name: string; value: string }[];
  timestamp: number;
  confidence: DiagnosisConfidence;
}

export interface LimitationDurations {
  none: number | null;
  cpu: number | null;
  bandwidth: number | null;
  other: number | null;
}

export interface OutboundMetrics {
  reportedFps: number | null;
  encodedFps: number | null;
  framesEncoded: number | null;
  sourceFps: number | null;
  sourceWidth: number | null;
  sourceHeight: number | null;
  sourceId: string | null;
  frameProductionVariation: number | null;
  sourceToEncodedGap: number | null;
  encodeTimePerFrameMs: number | null;
  totalEncodeTime: number | null;
  qualityLimitationReason: string | null;
  qualityLimitationDurations: LimitationDurations | null;
  targetBitrate: number | null;
  bytesSent: number | null;
  bitrate: number | null;
  frameWidth: number | null;
  frameHeight: number | null;
  keyFramesEncoded: number | null;
  keyFramesPerSec: number | null;
  nackCount: number | null;
  nackPerSec: number | null;
  pliCount: number | null;
  pliPerSec: number | null;
  firCount: number | null;
  firPerSec: number | null;
  /** Nome do encoder no `outbound-rtp`. null se o navegador não informou. */
  encoderImplementation: string | null;
  /** true quando o encoder se declara econômico. null se o stat não veio. false é medido. */
  powerEfficientEncoder: boolean | null;
}

export interface InboundMetrics {
  reportedFps: number | null;
  receivedFps: number | null;
  framesReceived: number | null;
  decodedFps: number | null;
  framesDecoded: number | null;
  droppedFps: number | null;
  framesDropped: number | null;
  decodeTimePerFrameMs: number | null;
  totalDecodeTime: number | null;
  keyFramesDecoded: number | null;
  keyFramesPerSec: number | null;
  packetsReceived: number | null;
  packetsLost: number | null;
  lossPct: number | null;
  jitterMs: number | null;
  jitterBufferAvgDelayMs: number | null;
  jitterBufferDelay: number | null;
  jitterBufferEmittedCount: number | null;
  freezes: number | null;
  freezeCount: number | null;
  freezeDurationSec: number | null;
  totalFreezesDuration: number | null;
  nackCount: number | null;
  nackPerSec: number | null;
  pliCount: number | null;
  pliPerSec: number | null;
  firCount: number | null;
  firPerSec: number | null;
  bytesReceived: number | null;
  bitrate: number | null;
  frameWidth: number | null;
  frameHeight: number | null;
  /** Nome do decoder no `inbound-rtp`. null se o navegador não informou. */
  decoderImplementation: string | null;
}

/** Sinais RTCP que o outro lado devolveu. Não são medição local daquele navegador. */
export interface RemoteInboundMetrics {
  packetsLost: number | null;
  lossPct: number | null;
  jitterMs: number | null;
  rttMs: number | null;
}

export interface NetworkMetrics {
  rttMs: number | null;
  route: IceRoute;
  localCandidateType: string | null;
  remoteCandidateType: string | null;
  protocol: string | null;
  availableOutgoingBitrate: number | null;
  availableIncomingBitrate: number | null;
  selectedPairId: string | null;
  selection: IceSelectionSource;
}

export interface PlaybackSample {
  timestamp: number;
  /**
   * Callbacks de requestVideoFrameCallback neste intervalo.
   * Não é FPS recebido, nem decodificado, nem quadro pintado na tela.
   * Fica null quando essa API não está em uso. Zero é uma contagem real de callbacks.
   */
  presentedFps: number | null;
  presentedFrames: number | null;
  /** Acumulado de totalVideoFrames. Inclui quadros descartados. Não é o total exibido. */
  totalPresentedFrames: number | null;
  /** Acumulado de droppedVideoFrames. */
  droppedFrames: number | null;
  droppedFps: number | null;
  corruptedFrames: number | null;
  corruptedFps: number | null;
  irregularIntervals: number;
  /** Ausência de callbacks com a aba visível e o vídeo tocando. Aba oculta não marca isto. */
  freezeSuspected: boolean;
  paused: boolean;
  api: PlaybackApi;
  visibilityState: string | null;
  hasFocus: boolean | null;
  videoWidth: number | null;
  videoHeight: number | null;
  currentTime: number | null;
  readyState: number | null;
  /** Delta de totalVideoFrames no intervalo. Inclui descartes. null no primeiro ciclo. */
  qualityTotalDelta: number | null;
  /** totalVideoFrames menos droppedVideoFrames no intervalo. Não prova pintura na tela. */
  qualityDisplayedEstimate: number | null;
  maxMediaTimeGapSec: number | null;
  processingDuration: number | null;
  /** expectedDisplayTime menos presentationTime, em segundos, quando os dois existem. */
  compositionLeadSec: number | null;
  lastFrame: CompositorFrameInfo | null;
  stall: PlaybackStall;
}

export interface StreamConfigSnapshot {
  resolution: string;
  frameRate: number;
  audio: boolean;
  audioMode?: string;
}

export interface MetricSample {
  timestamp: number;
  connectionId: string;
  role: EndpointRole;
  /** null no receptor: ele não sabe quantos espectadores o transmissor tem. */
  viewerCount: number | null;
  configuredFps: number | null;
  connectionState: string | null;
  iceConnectionState: string | null;
  dtMs: number | null;
  countersReset: boolean;
  videoCodec: string | null;
  audioCodec: string | null;
  /** true só quando os bytes ou pacotes de áudio desta direção aumentaram no intervalo. */
  hasAudio: boolean;
  audioBitrate: number | null;
  audioRtp: AudioRtp | null;
  audio: AudioFacts | null;
  outbound: OutboundMetrics | null;
  inbound: InboundMetrics | null;
  remoteInbound: RemoteInboundMetrics | null;
  network: NetworkMetrics;
  playback: PlaybackSample | null;
}

export interface ChartPoint {
  t: number;
  sourceFps: number | null;
  encodedFps: number | null;
  receivedFps: number | null;
  decodedFps: number | null;
  presentedFps: number | null;
  lossPct: number | null;
  bitrate: number | null;
  rttMs: number | null;
  jitterMs: number | null;
}

export type AudioCode =
  | 'DISABLED'
  | 'NOT_CAPTURED'
  | 'CAPTURED_NOT_SENT'
  | 'NOT_NEGOTIATED'
  | 'NOT_RECEIVED'
  | 'RECEIVED_MUTED'
  | 'PLAYING'
  | 'SENDING'
  | 'INSUFFICIENT';

/** Valores lidos da track. Campo ausente fica null. Não é o formato negociado no SDP. */
export interface AudioFormatFields {
  sampleRate: number | null;
  sampleSize: number | null;
  channelCount: number | null;
  latency: number | null;
  echoCancellation: boolean | null;
  noiseSuppression: boolean | null;
  autoGainControl: boolean | null;
  suppressLocalAudioPlayback: boolean | null;
}

export interface AudioCaptureObservation {
  settings: AudioFormatFields;
  constraints: AudioFormatFields | null;
  capabilities: AudioFormatFields | null;
  /** O que a superfície compartilhada informou. Não é o pedido que a página fez. */
  surfaceSuppressLocalAudioPlayback: boolean | null;
}

/** Parâmetros Opus conhecidos. O texto do SDP não entra aqui. */
export interface OpusFmtp {
  stereo: string | null;
  spropStereo: string | null;
  maxaveragebitrate: string | null;
  maxplaybackrate: string | null;
  spropMaxcapturerate: string | null;
  useinbandfec: string | null;
  usedtx: string | null;
  ptime: string | null;
  maxptime: string | null;
}

/** Seção de áudio já parseada. Não contém o SDP. `clockRate` não é o sample rate da captura. */
export interface AudioSdpInfo {
  present: boolean;
  rejected: boolean;
  direction: 'sendrecv' | 'sendonly' | 'recvonly' | 'inactive' | null;
  codecs: string[];
  codec: string | null;
  payloadType: string | null;
  clockRate: number | null;
  channels: number | null;
  fmtp: OpusFmtp;
}

/** Relatório `codec` do getStats. `clockRate` não é o sample rate da captura. */
export interface RtpCodecInfo {
  mimeType: string | null;
  clockRate: number | null;
  channels: number | null;
  fmtp: OpusFmtp;
}

/** Energia e nível. RMS não descreve o espectro nem a nitidez. */
export interface AudioSignalStats {
  audioLevel: number | null;
  totalAudioEnergy: number | null;
  totalSamplesDuration: number | null;
  rms: number | null;
  dbFs: number | null;
}

/** Recepção de áudio. Contadores de vídeo não entram nestes campos. */
export interface AudioInboundQuality {
  packetsReceived: number | null;
  packetsLost: number | null;
  packetsLostDelta: number | null;
  jitterMs: number | null;
  concealedSamples: number | null;
  concealedSamplesDelta: number | null;
  concealmentEvents: number | null;
  concealmentEventsDelta: number | null;
  silentConcealedSamples: number | null;
  silentConcealedSamplesDelta: number | null;
  fecPacketsReceived: number | null;
  fecPacketsReceivedDelta: number | null;
  fecPacketsDiscarded: number | null;
  fecPacketsDiscardedDelta: number | null;
  removedSamplesForAcceleration: number | null;
  removedSamplesDelta: number | null;
  insertedSamplesForDeceleration: number | null;
  insertedSamplesDelta: number | null;
  totalSamplesReceived: number | null;
  jitterBufferDelay: number | null;
  jitterBufferEmittedCount: number | null;
  jitterBufferAvgDelayMs: number | null;
}

/** Contadores de áudio desta direção. Relatório RTP sem bytes não conta como áudio funcionando. Bitrate não prova fidelidade. */
export interface AudioRtp {
  codec: string | null;
  packets: number | null;
  packetsPerSec: number | null;
  bytes: number | null;
  bitrate: number | null;
  samples: number | null;
  samplesPerSec: number | null;
  codecInfo: RtpCodecInfo | null;
  signal: AudioSignalStats | null;
  inbound: AudioInboundQuality | null;
}

export interface AudioFacts {
  role: EndpointRole;
  requested: boolean | null;
  audioMode: string | null;
  displaySurface: string | null;
  policy: string | null;
  returnedTracks: number | null;
  authorizedTracks: number | null;
  discardReason: string | null;
  capturedTracks: number | null;
  trackReadyState: string | null;
  trackEnabled: boolean | null;
  trackMuted: boolean | null;
  senderAttached: boolean | null;
  negotiated: boolean | null;
  direction: string | null;
  remoteAudioTracks: number | null;
  packetsPerSec: number | null;
  bitrate: number | null;
  samplesPerSec: number | null;
  codec: string | null;
  playbackMuted: boolean | null;
  playbackVolume: number | null;
  playbackPaused: boolean | null;
  playbackBlocked: boolean | null;
  playError: string | null;
  elementAudioTracks: number | null;
  captureFormat: AudioCaptureObservation | null;
  localNegotiation: AudioSdpInfo | null;
  remoteNegotiation: AudioSdpInfo | null;
  codecInfo: RtpCodecInfo | null;
  signal: AudioSignalStats | null;
  inbound: AudioInboundQuality | null;
}

export interface AudioDiagnosis {
  code: AudioCode;
  label: string;
  reason: string;
  timestamp: number;
}

export interface AudioPlaybackReport {
  muted: boolean;
  volume: number;
  paused: boolean;
  blocked: boolean;
  playError: string | null;
  elementAudioTracks: number;
  readyState: number;
}

export interface DiagEvent {
  timestamp: number;
  connectionId: string;
  category: DiagnosisCategory | 'SISTEMA' | 'ABR' | 'ÁUDIO';
  severity: EventSeverity;
  message: string;
  data: Record<string, number | string | null>;
}

export interface DiagnosticsSnapshot {
  sessionId: string;
  /** Transmissão e enlace compartilhados entre quem envia e quem recebe (correlação dos relatórios). */
  transmissionId?: string | null;
  linkId?: string | null;
  collectedFrom: number;
  streamConfig: StreamConfigSnapshot | null;
  adaptiveState: string | null;
  sample: MetricSample;
  diagnosis: Diagnosis;
  audioDiagnosis: AudioDiagnosis | null;
  chart: ChartPoint[];
  recentEvents: DiagEvent[];
}

export interface StatsReportLike {
  id: string;
  type: string;
  timestamp?: number;
  [key: string]: unknown;
}

/** Amostras de métrica e de playback por conexão. 600 s a 1 Hz cobrem um teste de 10 minutos. */
export const HISTORY_LIMIT = 600;
/** O gráfico do painel continua curto. O JSON é que guarda o histórico longo. */
export const CHART_LIMIT = 60;
/** Eventos de diagnóstico por conexão. O mesmo teto do histórico, para uma sessão de 10 minutos. */
export const EVENT_LIMIT = 600;
/** Um diagnóstico por amostra. O teto acompanha o histórico. */
export const DIAGNOSIS_LIMIT = 600;
export const UNAVAILABLE_LABEL = 'n/d';
