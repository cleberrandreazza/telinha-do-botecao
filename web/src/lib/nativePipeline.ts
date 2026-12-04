import { diffCounter, perSecond } from './diagnostics/math.ts';
import { HISTORY_LIMIT } from './diagnostics/types.ts';
import { isDiagnosticsRecording, onDiagnosticsRecordingChange } from './diagnostics/recording.ts';

/** Contadores da captura do app. Fora do desktop, ou antes da sessão, fica null. */

export interface NativePipelineStats {
  arrived: number | null;
  droppedInflight: number | null;
  droppedBudget: number | null;
  droppedPool: number | null;
  sent: number | null;
  /** Δ de `sent` por segundo. Quadros reais, sem repetição. null até um intervalo válido. */
  sentFps: number | null;
  ackWaitMs: number | null;
  reopened: number | null;
  drawMs: number | null;
  repeatedFrames: number | null;
}

/** Taxas da captura no intervalo entre duas leituras do Rust. Não é o total acumulado. */
export interface NativePipelinePerSecond {
  arrived: number | null;
  droppedInflight: number | null;
  droppedBudget: number | null;
  droppedPool: number | null;
  sent: number | null;
  reopened: number | null;
  repeatedFrames: number | null;
}

/**
 * Um ponto da série da sessão. `readAtMs` é o relógio da leitura no Rust.
 * `perSecond` divide o delta pelo intervalo real (`dtMs`), com a mesma janela
 * das outras taxas (200 ms a 5 s). A primeira leitura, o relógio inválido e
 * o contador que volta para trás ficam null.
 * `ackWaitMs` é a média desde o início da sessão nessa leitura, não uma taxa.
 * `drawMs` é o último desenho na página, não uma taxa.
 */
export interface NativePipelineDelta {
  readAtMs: number | null;
  dtMs: number | null;
  perSecond: NativePipelinePerSecond;
  ackWaitMs: number | null;
  drawMs: number | null;
}

export interface NativeCaptureRead {
  readAtMs: number | null;
  arrived: number | null;
  droppedInflight: number | null;
  droppedBudget: number | null;
  droppedPool: number | null;
  sent: number | null;
  ackWaitMs: number | null;
  reopened: number | null;
}

const EMPTY: NativePipelineStats = {
  arrived: null,
  droppedInflight: null,
  droppedBudget: null,
  droppedPool: null,
  sent: null,
  sentFps: null,
  ackWaitMs: null,
  reopened: null,
  drawMs: null,
  repeatedFrames: null,
};

let current: NativePipelineStats | null = null;
let pipelineError: string | null = null;
let repeat: (() => void) | null = null;
let sessionId: number | null = null;
let viewers = 0;
let sentAt: { sent: number; at: number } | null = null;
let sessionOpen = false;
/** Um único snapshot anterior da sessão. Não há cópia por conexão. */
let previousRead: (NativeCaptureRead & { repeatedFrames: number | null }) | null = null;
let series: NativePipelineDelta[] = [];

// A série só é guardada com o painel de diagnóstico aberto; abrir ou fechar apaga o que havia.
onDiagnosticsRecordingChange(() => {
  series = [];
});

/**
 * Com espectador, só repete depois de 2 períodos: um atraso normal de chegada
 * não vira quadro extra antes do quadro real. Sem espectador, espera 250 ms.
 */
export function repeatHoldMs(viewerCount: number, frameMs: number): number {
  const stall = frameMs * 2;
  return viewerCount > 0 ? stall : Math.max(stall, 250);
}

export function readNativePipeline(): NativePipelineStats | null {
  return current ? { ...current } : null;
}

/** Falha da transmissão nativa (WGC, GPU, NVENC ou MFT), inclusive em fallback VP9. */
export function readNativePipelineError(): string | null {
  return pipelineError;
}

export function noteNativePipelineError(error: string): void {
  const trimmed = error.trim();
  if (!trimmed) return;
  pipelineError = trimmed;
}

export function clearNativePipelineError(): void {
  pipelineError = null;
}

/** Série 1 Hz da sessão. null fora de uma captura nativa. [] antes da primeira leitura. */
export function readNativePipelineDelta(): NativePipelineDelta[] | null {
  if (!sessionOpen) return null;
  return series.map((item) => ({ ...item, perSecond: { ...item.perSecond } }));
}

function finiteNumber(value: number | null): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return value;
}

function rate(currentValue: number | null, previousValue: number | null, dtMs: number | null): number | null {
  return perSecond(diffCounter(finiteNumber(currentValue), finiteNumber(previousValue)).delta, dtMs);
}

export function openNativePipeline(id: number): void {
  sessionId = id;
  viewers = 0;
  sentAt = null;
  previousRead = null;
  series = [];
  sessionOpen = true;
  current = { ...EMPTY, repeatedFrames: 0 };
}

export function closeNativePipeline(id: number): void {
  if (id !== sessionId) return;
  current = null;
  repeat = null;
  sessionId = null;
  viewers = 0;
  sentAt = null;
  previousRead = null;
  series = [];
  sessionOpen = false;
  // Mantém `pipelineError` até a próxima sessão, para o relatório de diagnóstico.
}

/**
 * Grava uma leitura de `native_capture_stats`. As taxas usam `readAtMs` do Rust
 * e o intervalo real até a leitura anterior desta sessão.
 */
export function recordNativeCaptureStats(stats: NativeCaptureRead): void {
  if (!current || !sessionOpen) return;
  const readAtMs = finiteNumber(stats.readAtMs);
  const previous = previousRead;
  let dtMs: number | null = null;
  if (previous && readAtMs !== null && previous.readAtMs !== null) {
    const dt = readAtMs - previous.readAtMs;
    dtMs = dt >= 0 ? dt : null;
  }
  const repeatedFrames = current.repeatedFrames;
  const point: NativePipelineDelta = {
    readAtMs,
    dtMs,
    perSecond: {
      arrived: rate(stats.arrived, previous?.arrived ?? null, dtMs),
      droppedInflight: rate(stats.droppedInflight, previous?.droppedInflight ?? null, dtMs),
      droppedBudget: rate(stats.droppedBudget, previous?.droppedBudget ?? null, dtMs),
      droppedPool: rate(stats.droppedPool, previous?.droppedPool ?? null, dtMs),
      sent: rate(stats.sent, previous?.sent ?? null, dtMs),
      reopened: rate(stats.reopened, previous?.reopened ?? null, dtMs),
      repeatedFrames: rate(repeatedFrames, previous?.repeatedFrames ?? null, dtMs),
    },
    ackWaitMs: finiteNumber(stats.ackWaitMs),
    drawMs: finiteNumber(current.drawMs),
  };
  if (isDiagnosticsRecording()) {
    series.push(point);
    if (series.length > HISTORY_LIMIT) series.shift();
  }
  if (readAtMs !== null) {
    previousRead = {
      readAtMs,
      arrived: finiteNumber(stats.arrived),
      droppedInflight: finiteNumber(stats.droppedInflight),
      droppedBudget: finiteNumber(stats.droppedBudget),
      droppedPool: finiteNumber(stats.droppedPool),
      sent: finiteNumber(stats.sent),
      ackWaitMs: finiteNumber(stats.ackWaitMs),
      reopened: finiteNumber(stats.reopened),
      repeatedFrames: finiteNumber(repeatedFrames),
    };
  }
  patchNativePipeline({
    arrived: finiteNumber(stats.arrived),
    droppedInflight: finiteNumber(stats.droppedInflight),
    droppedBudget: finiteNumber(stats.droppedBudget),
    droppedPool: finiteNumber(stats.droppedPool),
    sent: finiteNumber(stats.sent),
    ackWaitMs: finiteNumber(stats.ackWaitMs),
    reopened: finiteNumber(stats.reopened),
  });
  if (readAtMs !== null && stats.sent !== null) noteSentSample(stats.sent, readAtMs);
}

export function currentRepeatHoldMs(frameMs: number): number {
  return repeatHoldMs(viewers, frameMs);
}

export function patchNativePipeline(patch: Partial<NativePipelineStats>): void {
  if (!current) return;
  current = { ...current, ...patch };
}

/** Grava o total `sent` e o FPS real (delta por segundo). A primeira leitura não inventa taxa. */
export function noteSentSample(sent: number, atMs: number): void {
  if (!current || !Number.isFinite(sent) || !Number.isFinite(atMs)) return;
  const previous = sentAt;
  sentAt = { sent, at: atMs };
  current.sent = sent;
  if (!previous) {
    current.sentFps = null;
    return;
  }
  const delta = diffCounter(sent, previous.sent);
  const dt = atMs - previous.at;
  current.sentFps = perSecond(delta.delta, Number.isFinite(dt) && dt >= 0 ? dt : null);
}

export function noteDraw(ms: number): void {
  if (!current || !Number.isFinite(ms)) return;
  current.drawMs = ms;
}

export function noteRepeat(): void {
  if (!current || current.repeatedFrames === null) return;
  current.repeatedFrames += 1;
}

export function bindNativeRepeat(fn: (() => void) | null): void {
  repeat = fn;
}

/** Quem entra para assistir pede o último quadro de novo. */
export function repeatNativeFrame(): void {
  repeat?.();
}

/** Sem espectador a captura nativa desacelera. Com alguém assistindo, volta ao fps pedido. */
export function noteNativeViewers(count: number): void {
  viewers = count > 0 ? count : 0;
  const id = sessionId;
  if (id === null) return;
  void import('@tauri-apps/api/core')
    .then(({ invoke }) => invoke('set_native_capture_viewers', { sessionId: id, viewers }))
    .catch(() => {});
}
