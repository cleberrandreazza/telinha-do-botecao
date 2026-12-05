import {
  readNativePipelineError,
  type NativePipelineDelta,
  type NativePipelineStats,
} from '../nativePipeline.ts';
import { isTauriDesktop } from '../utils.ts';
import { classifyAudio } from './audio.ts';
import { resolutionFacts, type CaptureProbe, type EncoderProbe, type ResolutionFacts } from './resolution.ts';
import type { TimelineEvent } from './timeline.ts';
import type {
  AudioDiagnosis,
  AudioFacts,
  DiagEvent,
  Diagnosis,
  MetricSample,
  PlaybackSample,
  StreamConfigSnapshot,
} from './types.ts';

export interface BrowserInfo {
  userAgent: string;
  name: string;
  version: string | null;
}

/** Versão deste formato. Sobe quando um campo muda de significado. */
export const DIAGNOSTICS_SCHEMA_VERSION = 3;

export interface DiagnosticReport {
  schemaVersion: number;
  /** `desktop` no app Tauri. `web` no navegador. */
  platform: 'desktop' | 'web';
  /** Versão de `src-tauri/tauri.conf.json`. null no site. */
  appVersion: string | null;
  sessionId: string;
  connectionId: string;
  /** Identifica este período contínuo de coleta local nesta conexão. */
  recordingSegmentId: string;
  /** ID gerado pelo servidor para uma transmissão de tela compartilhada. */
  transmissionId: string | null;
  /** ID do par de conexões compartilhado entre host e viewer. */
  linkId: string | null;
  role: 'sender' | 'receiver';
  browser: BrowserInfo;
  streamConfig: StreamConfigSnapshot | null;
  viewerCount: number | null;
  /** Início do monitor desta conexão. Não é a primeira amostra retida no histórico. */
  collectedFrom: number;
  /** Horário da última amostra. null se ainda não houve amostra. */
  collectedTo: number | null;
  /** Construção do WebRTCManager neste navegador. null se o relatório não veio de uma sessão. */
  sessionStartedAt: number | null;
  /** Construção do RTCPeerConnection. null se esse instante não foi observado. */
  connectionCreatedAt: number | null;
  /** Chamada de ConnectionMonitor.start. null se o monitor ainda não foi iniciado. */
  monitorStartedAt: number | null;
  /** Primeira vez em que connectionState ficou connected. null até isso acontecer. */
  firstConnectedAt: number | null;
  /** Primeira amostra WebRTC, mesmo que o histórico depois descarte as anteriores. */
  firstSampleAt: number | null;
  /** Linha do tempo da sessão. No remetente, a sessão inteira; no receptor, o ciclo desta conexão. */
  timeline: TimelineEvent[];
  history: MetricSample[];
  playback: PlaybackSample[];
  events: DiagEvent[];
  diagnoses: Diagnosis[];
  audio: AudioFacts | null;
  audioDiagnosis: AudioDiagnosis | null;
  capture: CaptureProbe | null;
  encoder: EncoderProbe | null;
  /** Contadores da captura do app. null no navegador e antes da primeira sessão nativa. */
  nativePipeline: NativePipelineStats | null;
  /** Falha da transmissão nativa (WGC, GPU, encoder). null se não houve erro registado. */
  nativePipelineError: string | null;
  resolution: ResolutionFacts;
  ice: {
    route: string;
    localCandidateType: string | null;
    remoteCandidateType: string | null;
    protocol: string | null;
    rttMs: number | null;
    selection: string;
  } | null;
  limitations: string[];
}

/** Motivo gravado quando uma conexão de envio fecha. */
export type SenderCloseReason = 'leave' | 'failed' | 'replaced';

/** Relatório final de uma conexão de envio, no instante em que ela fechou. */
export interface ClosedSenderConnection {
  /** Relógio da sessão no fechamento. */
  closedAt: number;
  reason: SenderCloseReason;
  report: DiagnosticReport;
}

/** Quantas conexões de envio fechadas o host guarda. A mais antiga sai. */
export const CLOSED_SENDER_LIMIT = 10;

/**
 * Acrescenta uma conexão fechada e descarta as mais antigas além do teto.
 * A lista fica da mais antiga retida para a mais nova.
 */
export function retainClosedSender(
  closed: ClosedSenderConnection[],
  next: ClosedSenderConnection,
  limit = CLOSED_SENDER_LIMIT,
): ClosedSenderConnection[] {
  const kept = [...closed, next];
  if (kept.length <= limit) return kept;
  return kept.slice(kept.length - limit);
}

const BANNED_KEY = /^(ip|address|ipaddress|relatedaddress|candidate|url|username|credential|password|token|authorization|cookie|cpf|nickname|sdp|peerid)$/i;
const KEEP_IP_LOOKING = /^(version|useragent|name|reason|message|value|codec|protocol|route|selection|state|category|severity|label|id)$/i;
const SKIP_REDACT = /^(version|useragent)$/i;
const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const IPV6 = /^[0-9a-f:]+$/i;
const EMBEDDED_IP = /(?:(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?|\[[0-9a-f:]+\](?::\d{1,5})?)/gi;

/** Tira endereços de um texto que pode aparecer na tela ou no JSON. */
export function redactAddresses(text: string): string {
  return text
    .replace(EMBEDDED_IP, (match, offset: number, source: string) => {
      const before = offset > 0 ? source[offset - 1] : '';
      const after = source[offset + match.length] ?? '';
      if (/\d/.test(before) || /[\d.]/.test(after)) return match;
      return '';
    })
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function parseBrowser(userAgent: string): BrowserInfo {
  const edge = userAgent.match(/Edg\/([\d.]+)/);
  const chrome = userAgent.match(/Chrome\/([\d.]+)/);
  const firefox = userAgent.match(/Firefox\/([\d.]+)/);
  const safari = userAgent.match(/Version\/([\d.]+).+Safari/);
  if (edge) return { userAgent, name: 'Edge', version: edge[1] };
  if (chrome) return { userAgent, name: 'Chrome', version: chrome[1] };
  if (firefox) return { userAgent, name: 'Firefox', version: firefox[1] };
  if (safari) return { userAgent, name: 'Safari', version: safari[1] };
  return { userAgent, name: userAgent ? 'desconhecido' : 'indisponível', version: null };
}

export function currentBrowser(): BrowserInfo {
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  return parseBrowser(ua);
}

export function reportPlatform(): 'desktop' | 'web' {
  return isTauriDesktop() ? 'desktop' : 'web';
}

/** Versão do executável, a mesma gravada em `tauri.conf.json` no build. null no site. */
export function reportAppVersion(): string | null {
  if (!isTauriDesktop()) return null;
  const value = typeof __DESKTOP_VERSION__ === 'string' ? __DESKTOP_VERSION__.trim() : '';
  return value || null;
}

/**
 * Por onde a transmissão saiu. `native`: Rust + encoder H.264 de hardware (app).
 * `browser`: getDisplayMedia no site. `browser-fallback`: getDisplayMedia no app porque o encoder não abriu.
 */
export type ShareMode = 'native' | 'browser' | 'browser-fallback';

export interface HostDiagnosticsEnvelope {
  schemaVersion: number;
  /** Modo da transmissão no momento da exportação. null sem transmissão ativa. */
  shareMode: ShareMode | null;
  /** Por que não é `native` no app (erro do encoder). null quando não se aplica. */
  shareModeReason: string | null;
  role: 'sender';
  platform: 'desktop' | 'web';
  appVersion: string | null;
  sessionId: string;
  /** Foto acumulada da captura. null no navegador e antes da sessão nativa. */
  nativePipeline: NativePipelineStats | null;
  /** Falha da pipeline nativa desta sessão. null se não houve erro. */
  nativePipelineError: string | null;
  /**
   * Série da sessão, uma leitura do Rust por ponto. Independente das conexões.
   * null fora da captura nativa. [] antes da primeira leitura.
   */
  nativePipelineDelta: NativePipelineDelta[] | null;
  /** Conexões de envio ainda abertas. [] quando não há espectador. */
  connections: DiagnosticReport[];
  /**
   * Relatório final das conexões de envio que já fecharam nesta página.
   * [] quando nenhuma fechou. No máximo CLOSED_SENDER_LIMIT, da mais antiga à mais nova.
   */
  closedConnections: ClosedSenderConnection[];
  /**
   * Relatório do encode nativo. null no navegador, no caminho antigo e antes da primeira leitura.
   * Não preenche connections nem nativePipeline.
   */
  nativeStream: NativeStreamReport | null;
}

export interface NativeStreamReport {
  readAtMs: number | null;
  encoder: string | null;
  targetBps: number | null;
  encodedBps: number | null;
  encodedFps: number | null;
  idr: {
    conexao: number;
    pli: number;
    fir: number;
    trocaBitrate: number;
    espontaneo: number;
    fila: number;
  };
  viewers: {
    viewer: number;
    transmissionId?: string | null;
    linkId?: string | null;
    queueMs: number | null;
    rttMs: number | null;
    loss: number | null;
    ice: {
      localCandidateType: string;
      remoteCandidateType: string;
      protocol: string;
      localRelayed?: boolean | null;
      remoteRelayed?: boolean | null;
      route?: string | null;
    } | null;
  }[];
  audio: {
    opusFrames: number;
    opusBytes: number;
    packets: number;
    rtpBytes: number;
    droppedSamples: number;
    silenceNoSource: number;
    gap: number;
    delayMs: number | null;
  } | null;
  /** `true` quando o STUN descobriu o caminho. O endereço não entra no relatório. */
  srflx?: boolean | null;
  srflxError?: string | null;
  turnConfigured?: boolean | null;
  turnActive?: boolean | null;
  turnStatus?: string | null;
  turnError?: string | null;
}

export function nativeStreamRows(report: NativeStreamReport | null): { label: string; value: string }[] {
  if (!report) return [];
  const bits = (bps: number | null) => (bps == null ? 'n/d' : `${(bps / 1_000_000).toFixed(2)} Mbps`);
  const rows = [
    { label: 'Encoder', value: report.encoder ?? 'n/d' },
    { label: 'Bitrate alvo', value: bits(report.targetBps) },
    { label: 'Bitrate codificado', value: bits(report.encodedBps) },
    { label: 'FPS codificado', value: report.encodedFps == null ? 'n/d' : report.encodedFps.toFixed(1) },
    {
      label: 'IDR',
      value: `conexão ${report.idr.conexao}, pli ${report.idr.pli}, fir ${report.idr.fir}, troca ${report.idr.trocaBitrate}, espontâneo ${report.idr.espontaneo}, fila ${report.idr.fila}`,
    },
  ];
  for (const viewer of report.viewers) {
    const ice = viewer.ice
      ? `${viewer.ice.route ?? viewer.ice.localCandidateType}/${viewer.ice.remoteCandidateType} ${viewer.ice.protocol}`
      : 'n/d';
    rows.push({
      label: `Espectador ${viewer.viewer}`,
      value: `fila ${viewer.queueMs == null ? 'n/d' : `${viewer.queueMs} ms`}, RTT ${viewer.rttMs == null ? 'n/d' : `${Math.round(viewer.rttMs)} ms`}, perda ${viewer.loss == null ? 'n/d' : `${(viewer.loss * 100).toFixed(1)}%`}, ICE ${ice}`,
    });
  }
  rows.push({
    label: 'TURN',
    value: report.turnStatus == null
      ? 'n/d'
      : redactAddresses([
          report.turnStatus,
          report.turnConfigured ? 'configurado' : '',
          report.turnActive ? 'ativo' : '',
          report.turnError ?? '',
        ].filter(Boolean).join(' ')),
  });
  rows.push({
    label: 'srflx',
    value: srflxStatus(report.srflx, report.srflxError),
  });
  rows.push({
    label: 'Áudio',
    value: report.audio
      ? `${report.audio.packets} pacotes, atraso ${report.audio.delayMs == null ? 'n/d' : `${report.audio.delayMs.toFixed(1)} ms`}`
      : 'n/d',
  });
  return rows;
}

export function sanitize<T>(value: T): T {
  return sanitizeValue(value) as T;
}

function srflxStatus(value: unknown, error: unknown): string {
  if (value === true || (typeof value === 'string' && value.length > 0)) return 'disponível';
  const detail = typeof error === 'string' ? redactAddresses(error) : '';
  if (value === false) return detail || 'ausente';
  return detail || 'n/d';
}

function sanitizeValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => sanitizeValue(item));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      if (BANNED_KEY.test(key)) continue;
      if (typeof inner === 'string') {
        const shown = SKIP_REDACT.test(key) ? inner : redactAddresses(inner);
        if (!shown) continue;
        const unbracketed = shown.startsWith('[') && shown.endsWith(']') ? shown.slice(1, -1) : shown;
        const host = unbracketed.replace(/:\d{1,5}$/, '');
        const looksLikeAddress = IPV4.test(shown)
          || IPV4.test(host)
          || (host.includes(':') && IPV6.test(host) && host.length > 2);
        if (!KEEP_IP_LOOKING.test(key) && looksLikeAddress) continue;
        out[key] = shown;
        continue;
      }
      out[key] = sanitizeValue(inner);
    }
    return out;
  }
  return value;
}

export function buildReport(input: {
  sessionId: string;
  /** Período de coleta (liga/desliga do diagnóstico); relatórios antigos vêm como 'legacy'. */
  recordingSegmentId?: string | null;
  transmissionId?: string | null;
  linkId?: string | null;
  collectedFrom: number;
  sessionStartedAt?: number | null;
  connectionCreatedAt?: number | null;
  monitorStartedAt?: number | null;
  firstConnectedAt?: number | null;
  firstSampleAt?: number | null;
  timeline?: TimelineEvent[];
  streamConfig: StreamConfigSnapshot | null;
  history: MetricSample[];
  playback: PlaybackSample[];
  events: DiagEvent[];
  diagnoses: Diagnosis[];
  browser?: BrowserInfo;
  capture?: CaptureProbe | null;
  encoder?: EncoderProbe | null;
}): DiagnosticReport {
  const latest = input.history[input.history.length - 1] ?? null;
  const report: DiagnosticReport = {
    schemaVersion: DIAGNOSTICS_SCHEMA_VERSION,
    platform: reportPlatform(),
    appVersion: reportAppVersion(),
    sessionId: input.sessionId,
    connectionId: latest?.connectionId ?? 'sem-conexao',
    recordingSegmentId: input.recordingSegmentId ?? 'legacy',
    transmissionId: input.transmissionId ?? null,
    linkId: input.linkId ?? null,
    role: latest?.role ?? 'receiver',
    browser: input.browser ?? currentBrowser(),
    streamConfig: input.streamConfig,
    viewerCount: latest?.viewerCount ?? null,
    collectedFrom: input.collectedFrom,
    collectedTo: latest?.timestamp ?? null,
    sessionStartedAt: input.sessionStartedAt ?? null,
    connectionCreatedAt: input.connectionCreatedAt ?? null,
    monitorStartedAt: input.monitorStartedAt ?? null,
    firstConnectedAt: input.firstConnectedAt ?? null,
    firstSampleAt: input.firstSampleAt ?? null,
    timeline: input.timeline ?? [],
    history: input.history,
    playback: input.playback,
    events: input.events,
    diagnoses: input.diagnoses,
    audio: latest?.audio ?? null,
    audioDiagnosis: latest?.audio ? classifyAudio(latest.audio, latest.timestamp) : null,
    capture: input.capture ?? null,
    encoder: input.encoder ?? null,
    // O Modo compatível (canvas) saiu do app: o campo fica null para o formato não mudar.
    nativePipeline: null,
    nativePipelineError: readNativePipelineError(),
    resolution: resolutionFacts(input.capture ?? null, latest),
    ice: latest ? {
      route: latest.network.route,
      localCandidateType: latest.network.localCandidateType,
      remoteCandidateType: latest.network.remoteCandidateType,
      protocol: latest.network.protocol,
      rttMs: latest.network.rttMs,
      selection: latest.network.selection,
    } : null,
    limitations: [
      'Medições apenas desta extremidade. O receptor não recebe o outbound de quem transmite.',
      'RTT ausente significa que o par ICE selecionado não foi identificado, não que o RTT seja zero.',
      'FPS zero é medição real. FPS solicitado não substitui FPS medido.',
      'Endereços IP, credenciais e conteúdo da tela não fazem parte deste arquivo.',
      'Áudio funcionando exige pacotes em movimento e, no receptor, o elemento desmutado. A existência de um relatório RTP não basta.',
      'Bitrate de áudio, clock rate RTP, flags stereo do Opus e o estado de reprodução não medem fidelidade. Sample rate e canais da captura, quando o navegador os expõe, são medidas diferentes. Campo ausente fica null, não zero. O SDP completo não é gravado.',
      'Resolução solicitada, da track, da origem WebRTC, codificada e recebida são medidas distintas. Um null não é preenchido com o número de outra etapa.',
      'presentedFps conta callbacks de requestVideoFrameCallback, não quadros pintados na tela. totalPresentedFrames é totalVideoFrames e inclui descartes. Sem a API, o valor fica null, não zero. Aba oculta não é congelamento.',
      'collectedFrom é o início do monitor, não a primeira amostra que restou no histórico. sessionStartedAt, connectionCreatedAt, monitorStartedAt, firstConnectedAt e firstSampleAt ficam null quando esse instante não foi observado. A linha do tempo não contém peerId, apelido nem IP.',
    ],
  };
  return sanitize(report);
}

export function buildHostEnvelope(input: {
  sessionId: string;
  connections: DiagnosticReport[];
  closedConnections?: ClosedSenderConnection[];
  platform?: 'desktop' | 'web';
  appVersion?: string | null;
  nativePipeline?: NativePipelineStats | null;
  nativePipelineError?: string | null;
  nativePipelineDelta?: NativePipelineDelta[] | null;
  nativeStream?: NativeStreamReport | null;
  shareMode?: ShareMode | null;
  shareModeReason?: string | null;
}): HostDiagnosticsEnvelope {
  const envelope: HostDiagnosticsEnvelope = {
    schemaVersion: DIAGNOSTICS_SCHEMA_VERSION,
    shareMode: input.shareMode ?? null,
    shareModeReason: input.shareModeReason ?? null,
    role: 'sender',
    platform: input.platform ?? reportPlatform(),
    appVersion: input.appVersion === undefined ? reportAppVersion() : input.appVersion,
    sessionId: input.sessionId,
    nativePipeline: input.nativePipeline ?? null,
    nativePipelineError: input.nativePipelineError === undefined ? readNativePipelineError() : input.nativePipelineError,
    nativePipelineDelta: input.nativePipelineDelta ?? null,
    connections: input.connections,
    closedConnections: input.closedConnections ?? [],
    nativeStream: input.nativeStream ?? null,
  };
  return sanitize(envelope);
}

/** Nome sugerido no seletor do app. O navegador continua com `reportFilename`. */
export function statsExportFilename(when = new Date()): string {
  const stamp = when.toISOString().replace(/[:.]/g, '-');
  return `telinha-stats-${stamp}.json`;
}

/** Esteira E2E (`__telinhaRelayQa`): guarda o JSON para o relay-bot em vez de abrir diálogo. */
function captureForQa(filename: string, json: string): boolean {
  if (typeof window === 'undefined') return false;
  const qa = (window as Window & { __telinhaRelayQa?: { exports?: Array<{ filename: string; json: string }> } })
    .__telinhaRelayQa;
  if (!qa || typeof qa !== 'object') return false;
  qa.exports = qa.exports ?? [];
  qa.exports.push({ filename, json });
  return true;
}

export function triggerJsonDownload(filename: string, data: unknown) {
  // Sem indentação: a indentação deixava o arquivo cerca de 1,6× maior.
  const json = JSON.stringify(sanitize(data));
  if (captureForQa(filename, json)) return json;
  if (isTauriDesktop()) {
    const defaultFilename = statsExportFilename();
    void import('@tauri-apps/api/core')
      .then(({ invoke }) => invoke<string | null>('save_json_file', { defaultFilename, content: json }))
      .catch((error: unknown) => {
        console.error('[diagnóstico] não salvou o JSON', error);
      });
    return json;
  }
  if (typeof document === 'undefined') return json;
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
  return json;
}

export function reportFilename(role: string, connectionId: string, when = new Date()): string {
  const stamp = when.toISOString().replace(/[:.]/g, '-');
  const shortId = connectionId.slice(0, 8) || 'conn';
  return `telinha-diagnostico-${role}-${shortId}-${stamp}.json`;
}


/** Registro fechado salvo localmente até a próxima exportação confirmada. */
export interface ArchivedDiagnosticRecord {
  id: string;
  recordedAt: number;
  reason: string;
  report: unknown;
}

const ARCHIVE_DB = 'telinha-diagnostics';
const ARCHIVE_DB_VERSION = 1;
const ARCHIVE_STORE = 'records';
const ARCHIVE_LIMIT = 300;

function openDiagnosticsArchive(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(ARCHIVE_DB, ARCHIVE_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(ARCHIVE_STORE)) {
        db.createObjectStore(ARCHIVE_STORE, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Não consegui abrir o arquivo local de diagnósticos.'));
  });
}

function diagnosticRecordId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `diag-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Guarda relatórios fechados no armazenamento local do navegador/WebView. */
const pendingDiagnosticWrites = new Set<Promise<string | null>>();
const pendingDiagnosticTasks = new Set<Promise<unknown>>();

/** Registra operações assíncronas (ex.: leitura final do Rust) antes da gravação no IndexedDB. */
export function trackDiagnosticArchiveTask<T>(task: Promise<T>): Promise<T> {
  pendingDiagnosticTasks.add(task);
  return task.finally(() => pendingDiagnosticTasks.delete(task));
}

/** Espera gravações iniciadas por encerramento de conexão ou desativação da coleta. */
export async function flushDiagnosticArchiveWrites(): Promise<void> {
  while (pendingDiagnosticTasks.size > 0 || pendingDiagnosticWrites.size > 0) {
    await Promise.all([...pendingDiagnosticTasks, ...pendingDiagnosticWrites]);
  }
}

/** Guarda relatórios fechados no armazenamento local do navegador/WebView. */
export async function archiveDiagnosticReport(
  report: unknown,
  reason: string,
  stableId?: string,
): Promise<string | null> {
  const operation = (async (): Promise<string | null> => {
    let db: IDBDatabase | null = null;
    try {
      db = await openDiagnosticsArchive();
      if (!db) return null;
      const record: ArchivedDiagnosticRecord = {
        id: stableId ?? diagnosticRecordId(),
        recordedAt: Date.now(),
        reason: reason.slice(0, 80),
        report: sanitize(report),
      };
      await new Promise<void>((resolve, reject) => {
        const tx = db!.transaction(ARCHIVE_STORE, 'readwrite');
        tx.objectStore(ARCHIVE_STORE).put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('Falha ao gravar diagnóstico.'));
        tx.onabort = () => reject(tx.error ?? new Error('Gravação de diagnóstico cancelada.'));
      });
      const all = await readArchivedDiagnosticReports();
      if (all.length > ARCHIVE_LIMIT) {
        await deleteArchivedDiagnosticReports(all.slice(0, all.length - ARCHIVE_LIMIT).map((item) => item.id));
      }
      return record.id;
    } catch (error) {
      console.warn('[diagnostics] não foi possível persistir o relatório', error);
      return null;
    } finally {
      db?.close();
    }
  })();
  pendingDiagnosticWrites.add(operation);
  try {
    return await operation;
  } finally {
    pendingDiagnosticWrites.delete(operation);
  }
}

export async function readArchivedDiagnosticReports(): Promise<ArchivedDiagnosticRecord[]> {
  let db: IDBDatabase | null = null;
  try {
    db = await openDiagnosticsArchive();
    if (!db) return [];
    const records = await new Promise<ArchivedDiagnosticRecord[]>((resolve, reject) => {
      const tx = db!.transaction(ARCHIVE_STORE, 'readonly');
      const request = tx.objectStore(ARCHIVE_STORE).getAll();
      request.onsuccess = () => resolve(request.result as ArchivedDiagnosticRecord[]);
      request.onerror = () => reject(request.error ?? new Error('Falha ao ler diagnósticos.'));
    });
    return records.sort((a, b) => a.recordedAt - b.recordedAt);
  } finally {
    db?.close();
  }
}

export async function deleteArchivedDiagnosticReports(ids: string[]): Promise<void> {
  if (!ids.length) return;
  let db: IDBDatabase | null = null;
  try {
    db = await openDiagnosticsArchive();
    if (!db) throw new Error('Armazenamento local indisponível.');
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction(ARCHIVE_STORE, 'readwrite');
      const store = tx.objectStore(ARCHIVE_STORE);
      for (const id of ids) store.delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Falha ao limpar diagnósticos exportados.'));
      tx.onabort = () => reject(tx.error ?? new Error('Limpeza de diagnósticos cancelada.'));
    });
  } finally {
    db?.close();
  }
}

export interface DiagnosticsZipFile {
  name: string;
  content: string | Uint8Array;
}

function zipCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function zipU16(value: number): Uint8Array {
  const bytes = new Uint8Array(2);
  new DataView(bytes.buffer).setUint16(0, value, true);
  return bytes;
}

function zipU32(value: number): Uint8Array {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value >>> 0, true);
  return bytes;
}

function zipJoin(parts: Uint8Array[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.byteLength;
  }
  return result;
}

/** ZIP STORE: arquivo padrão, sem compressão, sem dependência npm. */
export function createDiagnosticsZip(files: DiagnosticsZipFile[]): Uint8Array {
  if (!files.length) throw new Error('Não há arquivos para incluir no ZIP.');
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;
  for (const file of files) {
    const safeName = file.name.replace(/^[/\\]+/, '').replace(/\\/g, '/');
    const name = encoder.encode(safeName);
    const data = typeof file.content === 'string' ? encoder.encode(file.content) : file.content;
    if (name.byteLength > 0xffff || data.byteLength > 0xffffffff) {
      throw new Error(`Arquivo grande demais para ZIP: ${safeName}`);
    }
    const crc = zipCrc32(data);
    const localHeader = zipJoin([
      zipU32(0x04034b50), zipU16(20), zipU16(0x0800), zipU16(0), zipU16(0), zipU16(0x21),
      zipU32(crc), zipU32(data.byteLength), zipU32(data.byteLength), zipU16(name.byteLength), zipU16(0), name,
    ]);
    localParts.push(localHeader, data);
    centralParts.push(zipJoin([
      zipU32(0x02014b50), zipU16(20), zipU16(20), zipU16(0x0800), zipU16(0), zipU16(0), zipU16(0x21),
      zipU32(crc), zipU32(data.byteLength), zipU32(data.byteLength), zipU16(name.byteLength),
      zipU16(0), zipU16(0), zipU16(0), zipU16(0), zipU32(0), zipU32(offset), name,
    ]));
    offset += localHeader.byteLength + data.byteLength;
  }
  const localData = zipJoin(localParts);
  const centralDirectory = zipJoin(centralParts);
  const end = zipJoin([
    zipU32(0x06054b50), zipU16(0), zipU16(0), zipU16(files.length), zipU16(files.length),
    zipU32(centralDirectory.byteLength), zipU32(localData.byteLength), zipU16(0),
  ]);
  return zipJoin([localData, centralDirectory, end]);
}
