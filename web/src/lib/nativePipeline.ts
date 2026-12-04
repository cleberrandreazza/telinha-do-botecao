/**
 * Formato dos campos `nativePipeline` e `nativePipelineDelta` do relatório (schemaVersion 1).
 * Vinham do antigo Modo compatível (captura crua desenhada num canvas), que saiu do app.
 * Os campos continuam no JSON, sempre null, para leitores do formato não quebrarem.
 */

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

let pipelineError: string | null = null;

/** Falha da transmissão nativa (WGC, GPU, NVENC ou MFT). */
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
