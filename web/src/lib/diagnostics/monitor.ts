import { attachAudio, audioEvents, classifyAudio, type AudioCaptureContext, type AudioLinkContext } from './audio.ts';
import { classifyDiagnosis } from './classify.ts';
import { detectEvents, shouldEmit } from './events.ts';
import { archiveDiagnosticReport, buildReport, type BrowserInfo, type DiagnosticReport } from './export.ts';
import type { CaptureProbe, EncoderProbe } from './resolution.ts';
import { buildChart } from './format.ts';
import { buildSample, emptyCounters, reportsFrom, type CounterSnapshot } from './parse.ts';
import type {
  DiagEvent,
  Diagnosis,
  DiagnosticsSnapshot,
  EventSeverity,
  AudioDiagnosis,
  AudioPlaybackReport,
  MetricSample,
  PlaybackSample,
  StatsReportLike,
  StreamConfigSnapshot,
} from './types.ts';
import type { TimelineEvent } from './timeline.ts';
import { CHART_LIMIT, DIAGNOSIS_LIMIT, EVENT_LIMIT, HISTORY_LIMIT } from './types.ts';

export interface PeerConnectionLike {
  connectionState: string;
  iceConnectionState: string;
  getStats: () => Promise<{ forEach: (cb: (report: StatsReportLike) => void) => void }>;
}

export interface MonitorContext {
  viewerCount: number | null;
  configuredFps: number | null;
  streamConfig: StreamConfigSnapshot | null;
  adaptiveState: string | null;
  audioCapture?: AudioCaptureContext | null;
  audioLink?: AudioLinkContext | null;
  remoteAudioTracks?: number | null;
  captureProbe?: CaptureProbe | null;
  encoderProbe?: EncoderProbe | null;
}

export interface SessionTimelineView {
  sessionStartedAt: number;
  events: TimelineEvent[];
}

export interface MonitorOptions {
  pc: PeerConnectionLike;
  role: 'sender' | 'receiver';
  sessionId: string;
  transmissionId?: string | null;
  linkId?: string | null;
  connectionId?: string;
  intervalMs?: number;
  now?: () => number;
  /** Horário em que o RTCPeerConnection foi construído. Não é copiado do monitor. */
  connectionCreatedAt?: number | null;
  onFirstSample?: (connectionId: string) => void;
  onConnected?: (connectionId: string) => void;
  sessionTimeline?: () => SessionTimelineView;
  getContext: () => MonitorContext;
  /** Ajuste da amostra exibida (ex.: live no mpv). Os contadores brutos não passam por aqui. */
  adjustSample?: (sample: MetricSample) => MetricSample;
}

function newId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/** Amostras que ficam sempre em memória: o classificador e o gráfico do painel usam só esta janela. */
export const LIVE_WINDOW = CHART_LIMIT;

/**
 * Uma coleta de getStats por conexão e por ciclo.
 * O painel e o ABR leem o resultado; não disparam outra consulta.
 * Sem gravação, só a janela curta (`LIVE_WINDOW`) fica em memória. O histórico de exportação
 * (amostras, reprodução, eventos e diagnósticos) existe só entre `startRecording` e `stopRecording`.
 */
export class ConnectionMonitor {
  readonly connectionId: string;
  readonly role: 'sender' | 'receiver';
  readonly sessionId: string;
  readonly transmissionId: string | null;
  readonly linkId: string | null;
  private readonly pc: PeerConnectionLike;
  private readonly intervalMs: number;
  private readonly getContext: () => MonitorContext;
  private timer: ReturnType<typeof setInterval> | null = null;
  private inFlight = false;
  private stopped = false;
  private generation = 0;
  private live: MetricSample[] = [];
  private livePlayback: PlaybackSample[] = [];
  private recording = false;
  private recordingStartedAt: number | null = null;
  private lastArchiveAt = 0;
  private recordingSegmentId = newId();
  private history: MetricSample[] = [];
  private playbackHistory: PlaybackSample[] = [];
  private events: DiagEvent[] = [];
  private diagnoses: Diagnosis[] = [];
  private counters: CounterSnapshot = emptyCounters();
  private listeners = new Set<(snapshot: DiagnosticsSnapshot) => void>();
  private anyListeners = new Set<() => void>();
  private onSample?: (sample: MetricSample) => void;
  private lastDiagnosis: Diagnosis | null = null;
  private eventCooldown = new Map<string, { at: number; severity: EventSeverity }>();
  private readonly now: () => number;
  private readonly constructedAt: number;
  private monitorStartedAt: number | null = null;
  private readonly connectionCreatedAt: number | null;
  private firstConnectedAt: number | null = null;
  private firstSampleAt: number | null = null;
  private readonly onFirstSample?: (connectionId: string) => void;
  private readonly adjustSample?: (sample: MetricSample) => MetricSample;
  private readonly onConnected?: (connectionId: string) => void;
  private readonly sessionTimeline?: () => SessionTimelineView;
  private streamConfig: StreamConfigSnapshot | null = null;
  private adaptiveState: string | null = null;
  private lastPlayback: PlaybackSample | null = null;
  private playbackAudio: AudioPlaybackReport | null = null;
  private lastAudio: AudioDiagnosis | null = null;

  constructor(options: MonitorOptions) {
    this.pc = options.pc;
    this.role = options.role;
    this.sessionId = options.sessionId;
    this.transmissionId = options.transmissionId ?? null;
    this.linkId = options.linkId ?? null;
    this.connectionId = options.connectionId ?? newId();
    this.intervalMs = options.intervalMs ?? 1000;
    this.getContext = options.getContext;
    this.now = options.now ?? Date.now;
    this.constructedAt = this.now();
    this.connectionCreatedAt = options.connectionCreatedAt ?? null;
    this.onFirstSample = options.onFirstSample;
    this.adjustSample = options.adjustSample;
    this.onConnected = options.onConnected;
    this.sessionTimeline = options.sessionTimeline;
  }

  start() {
    if (this.monitorStartedAt === null) this.monitorStartedAt = this.now();
    if (this.timer || this.stopped) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.intervalMs);
  }

  stop() {
    this.stopped = true;
    this.generation += 1;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.listeners.clear();
    this.anyListeners.clear();
    this.onSample = undefined;
    this.recording = false;
    this.recordingStartedAt = null;
    this.live = [];
    this.livePlayback = [];
    this.history = [];
    this.playbackHistory = [];
    this.events = [];
    this.diagnoses = [];
    this.counters = emptyCounters();
    this.lastDiagnosis = null;
    this.lastPlayback = null;
    this.playbackAudio = null;
    this.lastAudio = null;
    this.eventCooldown.clear();
  }

  get isStopped() {
    return this.stopped;
  }

  get isRecording() {
    return this.recording;
  }

  /** Identifica este período contínuo de coleta para não sobrescrever períodos anteriores. */
  get recordingArchiveId(): string {
    return this.recordingSegmentId;
  }

  /** Começa um histórico novo para exportação. O que havia antes não existe mais. */
  startRecording() {
    if (this.stopped) return;
    this.clearRecording();
    this.recording = true;
    this.recordingStartedAt = this.now();
    this.recordingSegmentId = newId();
    this.lastArchiveAt = this.recordingStartedAt;
  }

  /** Para a gravação e apaga o histórico. A janela curta continua para o ABR e o painel. */
  stopRecording() {
    this.recording = false;
    this.recordingStartedAt = null;
    this.lastArchiveAt = 0;
    this.clearRecording();
  }

  private clearRecording() {
    this.history = [];
    this.playbackHistory = [];
    this.events = [];
    this.diagnoses = [];
  }

  markConnected() {
    if (this.firstConnectedAt !== null || this.pc.connectionState !== 'connected') return;
    this.firstConnectedAt = this.now();
    this.onConnected?.(this.connectionId);
  }

  setSampleListener(listener: ((sample: MetricSample) => void) | undefined) {
    this.onSample = listener;
  }

  subscribe(listener: (snapshot: DiagnosticsSnapshot) => void): () => void {
    if (this.stopped) return () => {};
    this.listeners.add(listener);
    const current = this.getSnapshot();
    if (current) listener(current);
    return () => this.listeners.delete(listener);
  }

  subscribeAny(listener: () => void): () => void {
    if (this.stopped) return () => {};
    this.anyListeners.add(listener);
    return () => this.anyListeners.delete(listener);
  }

  pushPlayback(raw: PlaybackSample): boolean {
    if (this.stopped) return false;
    const latest = this.live[this.live.length - 1];
    // Mesmo ajuste do tick: sem ele, a leitura do `<video>` apagaria os números do mpv.
    const sample = (latest && this.adjustSample?.({ ...latest, playback: raw }).playback) ?? raw;
    this.lastPlayback = sample;
    this.livePlayback.push(sample);
    if (this.livePlayback.length > LIVE_WINDOW) this.livePlayback.shift();
    if (this.recording) {
      this.playbackHistory.push(sample);
      if (this.playbackHistory.length > HISTORY_LIMIT) this.playbackHistory.shift();
    }
    if (latest && Math.abs(latest.timestamp - sample.timestamp) <= 2000) {
      latest.playback = sample;
      this.reclassify();
    }
    this.emit();
    return true;
  }

  pushAudioPlayback(report: AudioPlaybackReport): boolean {
    if (this.stopped) return false;
    const previous = this.live[this.live.length - 1]?.audio ?? null;
    this.playbackAudio = report;
    const latest = this.live[this.live.length - 1];
    if (latest?.audio) {
      latest.audio = {
        ...latest.audio,
        playbackMuted: report.muted,
        playbackVolume: report.volume,
        playbackPaused: report.paused,
        playbackBlocked: report.blocked,
        playError: report.playError,
        elementAudioTracks: report.elementAudioTracks,
      };
      this.noteAudio(previous, latest.audio);
      this.emit();
    }
    return true;
  }

  recordEvent(event: Omit<DiagEvent, 'connectionId' | 'timestamp'> & { timestamp?: number }) {
    if (this.stopped) return;
    this.pushEvent({
      timestamp: event.timestamp ?? this.now(),
      connectionId: this.connectionId,
      category: event.category,
      severity: event.severity,
      message: event.message,
      data: event.data,
    });
    this.emit();
  }

  /** Histórico gravado (vazio sem painel de diagnóstico aberto). */
  getHistory(): MetricSample[] {
    return this.history.slice();
  }

  /** Janela curta sempre em memória, no máximo `LIVE_WINDOW` amostras. */
  getLiveWindow(): MetricSample[] {
    return this.live.slice();
  }

  getSnapshot(): DiagnosticsSnapshot | null {
    const sample = this.live[this.live.length - 1];
    if (!sample && !this.lastPlayback) return null;
    const diagnosis = this.lastDiagnosis ?? (sample ? classifyDiagnosis(this.live) : {
      category: 'NENHUMA' as const,
      state: 'INDETERMINADO' as const,
      confidence: 'baixo' as const,
      reason: 'Ainda não há amostras WebRTC.',
      evidence: [],
      timestamp: this.lastPlayback?.timestamp ?? this.now(),
    });
    const baseSample: MetricSample = sample ?? {
      timestamp: this.lastPlayback!.timestamp,
      connectionId: this.connectionId,
      role: this.role,
      viewerCount: null,
      configuredFps: null,
      connectionState: this.pc.connectionState,
      iceConnectionState: this.pc.iceConnectionState,
      dtMs: null,
      countersReset: false,
      videoCodec: null,
      audioCodec: null,
      hasAudio: false,
      audioBitrate: null,
      audioRtp: null,
      audio: null,
      outbound: null,
      inbound: null,
      remoteInbound: null,
      network: {
        rttMs: null,
        route: 'unknown',
        localCandidateType: null,
        remoteCandidateType: null,
        protocol: null,
        availableOutgoingBitrate: null,
        availableIncomingBitrate: null,
        selectedPairId: null,
        selection: 'none',
      },
      playback: this.lastPlayback,
    };
    return {
      sessionId: this.sessionId,
      transmissionId: this.transmissionId,
      linkId: this.linkId,
      collectedFrom: this.recordingStartedAt ?? this.monitorStartedAt ?? this.constructedAt,
      streamConfig: this.streamConfig,
      adaptiveState: this.adaptiveState,
      sample: { ...baseSample, playback: baseSample.playback ?? this.lastPlayback },
      diagnosis,
      audioDiagnosis: this.lastAudio,
      chart: buildChart(this.live.slice(-CHART_LIMIT), this.livePlayback.slice(-CHART_LIMIT)),
      recentEvents: this.events.slice(-8).reverse(),
    };
  }

  exportReport(browser?: BrowserInfo): DiagnosticReport {
    const context = this.getContext();
    const session = this.sessionTimeline?.() ?? null;
    const timeline = session?.events ?? [];
    const visible = this.role === 'sender'
      ? timeline
      : timeline.filter((event) => event.connectionId === null || event.connectionId === this.connectionId);
    return buildReport({
      sessionId: this.sessionId,
      recordingSegmentId: this.recordingSegmentId,
      transmissionId: this.transmissionId,
      linkId: this.linkId,
      collectedFrom: this.recordingStartedAt ?? this.monitorStartedAt ?? this.constructedAt,
      sessionStartedAt: session?.sessionStartedAt ?? null,
      connectionCreatedAt: this.connectionCreatedAt,
      monitorStartedAt: this.monitorStartedAt,
      firstConnectedAt: this.firstConnectedAt,
      firstSampleAt: this.firstSampleAt,
      timeline: visible,
      streamConfig: context.streamConfig ?? this.streamConfig,
      history: this.history.slice(),
      playback: this.playbackHistory.slice(),
      events: this.events.slice(),
      diagnoses: this.diagnoses.slice(),
      browser,
      capture: context.captureProbe ?? null,
      encoder: context.encoderProbe ?? null,
    });
  }

  async tick() {
    if (this.stopped || this.inFlight) return;
    this.inFlight = true;
    const generation = this.generation;
    try {
      if (this.pc.connectionState === 'closed') return;
      const raw = await this.pc.getStats();
      if (this.stopped || generation !== this.generation) return;
      if (this.firstConnectedAt === null && this.pc.connectionState === 'connected') this.markConnected();
      const context = this.getContext();
      this.streamConfig = context.streamConfig;
      this.adaptiveState = context.adaptiveState;
      const built = buildSample({
        reports: reportsFrom(raw),
        previous: this.counters,
        role: this.role,
        wallTime: this.now(),
        connectionId: this.connectionId,
        viewerCount: context.viewerCount,
        configuredFps: context.configuredFps,
        connectionState: this.pc.connectionState,
        iceConnectionState: this.pc.iceConnectionState,
        playback: this.lastPlayback,
      });
      if (this.stopped || generation !== this.generation) return;
      // Único ponto de ajuste: painel, sala, eventos e classificação leem a amostra daqui.
      if (this.adjustSample) built.sample = this.adjustSample(built.sample);
      const previousAudio = this.live[this.live.length - 1]?.audio ?? null;
      built.sample.audio = attachAudio({
        role: this.role,
        rtp: built.sample.audioRtp,
        capture: context.audioCapture ?? null,
        link: context.audioLink ?? null,
        remoteAudioTracks: context.remoteAudioTracks ?? null,
        playback: this.playbackAudio,
      });
      this.noteAudio(previousAudio, built.sample.audio);
      this.counters = built.counters;
      if (this.firstSampleAt === null) {
        this.firstSampleAt = built.sample.timestamp;
        this.onFirstSample?.(this.connectionId);
      }
      const previous = this.live[this.live.length - 1] ?? null;
      this.live.push(built.sample);
      if (this.live.length > LIVE_WINDOW) this.live.shift();
      if (this.recording) {
        this.history.push(built.sample);
        if (this.history.length > HISTORY_LIMIT) this.history.shift();
      }
      this.consumeEvents(previous, built.sample);
      this.reclassify();
      this.emit();
      this.onSample?.(built.sample);
      if (this.recording && built.sample.timestamp - this.lastArchiveAt >= 60_000) {
        this.lastArchiveAt = built.sample.timestamp;
        const report = this.exportReport();
        void archiveDiagnosticReport(
          report,
          'checkpoint',
          `active:${report.sessionId}:${report.connectionId}:${this.recordingSegmentId}`,
        );
      }
    } catch {
      // getStats falha durante renegociação ou fechamento
    } finally {
      this.inFlight = false;
    }
  }

  private noteAudio(previous: MetricSample['audio'], current: MetricSample['audio']) {
    this.lastAudio = classifyAudio(current);
    for (const draft of audioEvents(previous, current)) {
      const key = `ÁUDIO:${draft.message}`;
      const prev = this.eventCooldown.get(key);
      const now = this.now();
      if (!shouldEmit(prev?.at, now, draft.severity, prev?.severity)) continue;
      this.eventCooldown.set(key, { at: now, severity: draft.severity });
      this.pushEvent({
        timestamp: now,
        connectionId: this.connectionId,
        category: 'ÁUDIO',
        severity: draft.severity,
        message: draft.message,
        data: { estado: this.lastAudio.code },
      });
    }
  }

  private reclassify() {
    if (!this.live.length) return;
    const diagnosis = classifyDiagnosis(this.live);
    const changed = !this.lastDiagnosis
      || this.lastDiagnosis.state !== diagnosis.state
      || this.lastDiagnosis.category !== diagnosis.category;
    this.lastDiagnosis = diagnosis;
    // Só a mudança entra no histórico: um diagnóstico por segundo repetia o mesmo estado.
    if (this.recording && (changed || !this.diagnoses.length)) {
      this.diagnoses.push(diagnosis);
      if (this.diagnoses.length > DIAGNOSIS_LIMIT) this.diagnoses.shift();
    }
    if (changed && this.live.length >= 3) {
      this.pushEvent({
        timestamp: diagnosis.timestamp,
        connectionId: this.connectionId,
        category: diagnosis.category,
        severity: diagnosis.state === 'CRÍTICO' ? 'crítico' : diagnosis.state === 'ATENÇÃO' ? 'atenção' : 'info',
        message: 'Mudança do estado de diagnóstico.',
        data: { estado: diagnosis.state, categoria: diagnosis.category },
      });
    }
  }

  private consumeEvents(previous: MetricSample | null, current: MetricSample) {
    for (const draft of detectEvents(previous, current)) {
      const key = `${draft.category}:${draft.message}`;
      const prev = this.eventCooldown.get(key);
      if (!shouldEmit(prev?.at, draft.timestamp, draft.severity, prev?.severity)) continue;
      this.eventCooldown.set(key, { at: draft.timestamp, severity: draft.severity });
      this.pushEvent({ ...draft, connectionId: this.connectionId });
    }
  }

  private pushEvent(event: DiagEvent) {
    if (!this.recording) return;
    this.events.push(event);
    if (this.events.length > EVENT_LIMIT) this.events.shift();
  }

  private emit() {
    if (this.stopped) return;
    const snapshot = this.getSnapshot();
    if (snapshot) {
      for (const listener of this.listeners) listener(snapshot);
    }
    for (const listener of this.anyListeners) listener();
  }
}
