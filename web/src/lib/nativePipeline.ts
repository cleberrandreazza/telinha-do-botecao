/** Contadores da captura do app. Fora do desktop, ou antes da sessão, fica null. */

export interface NativePipelineStats {
  arrived: number | null;
  droppedInflight: number | null;
  droppedBudget: number | null;
  droppedPool: number | null;
  sent: number | null;
  ackWaitMs: number | null;
  reopened: number | null;
  drawMs: number | null;
  repeatedFrames: number | null;
}

const EMPTY: NativePipelineStats = {
  arrived: null,
  droppedInflight: null,
  droppedBudget: null,
  droppedPool: null,
  sent: null,
  ackWaitMs: null,
  reopened: null,
  drawMs: null,
  repeatedFrames: null,
};

let current: NativePipelineStats | null = null;
let repeat: (() => void) | null = null;
let sessionId: number | null = null;
let viewers = 0;

/** Sem espectador, o redesenho local também espera 250 ms. */
export function repeatHoldMs(viewerCount: number, frameMs: number): number {
  return viewerCount > 0 ? frameMs : Math.max(frameMs, 250);
}

export function readNativePipeline(): NativePipelineStats | null {
  return current ? { ...current } : null;
}

export function openNativePipeline(id: number): void {
  sessionId = id;
  viewers = 0;
  current = { ...EMPTY, repeatedFrames: 0 };
}

export function closeNativePipeline(): void {
  current = null;
  repeat = null;
  sessionId = null;
  viewers = 0;
}

export function currentRepeatHoldMs(frameMs: number): number {
  return repeatHoldMs(viewers, frameMs);
}

export function patchNativePipeline(patch: Partial<NativePipelineStats>): void {
  if (!current) return;
  current = { ...current, ...patch };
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
