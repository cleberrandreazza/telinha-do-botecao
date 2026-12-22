import { PENDING_SEEK_TOLERANCE_S } from './party/pendingSeek.ts';

/**
 * Enquanto o dedo arrasta, a barra ignora o tempo que o player ainda reporta.
 * Solta só quando o playhead chega no trecho pedido, para o botão não voltar.
 */
export function nextSeekHold(hold: number | null, reported: number, dragging: boolean): number | null {
  if (hold === null || dragging) return hold;
  if (!Number.isFinite(reported) || !Number.isFinite(hold)) return hold;
  if (Math.abs(reported - hold) <= PENDING_SEEK_TOLERANCE_S) return null;
  return hold;
}

/** Posição na barra, de 0 a 100. Não depende de quem pode mexer no tempo. */
export function seekPercent(value: number, max: number): number {
  if (!(max > 0) || !Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, (value / max) * 100));
}
