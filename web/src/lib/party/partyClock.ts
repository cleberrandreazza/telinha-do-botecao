import type { PartyState } from './partyTypes';

/** Posição esperada agora, dado o relógio do servidor. */
export function expectedPosition(
  state: Pick<PartyState, 'playing' | 'position' | 'serverTs' | 'playbackRate'>,
  serverNowMs: number,
  duration?: number,
): number {
  const elapsed = state.playing ? Math.max(0, (serverNowMs - state.serverTs) / 1000) * (state.playbackRate ?? 1) : 0;
  const position = state.position + elapsed;
  if (duration && Number.isFinite(duration) && duration > 0) return Math.min(position, duration);
  return position;
}

/** Diferença (ms) entre o relógio do servidor e o local, com metade do RTT de correção. */
export function estimateServerOffset(serverNowMs: number, clientNowMs: number, rttMs: number | null): number {
  return serverNowMs + (rttMs ?? 0) / 2 - clientNowMs;
}

export const SEEK_THRESHOLD_S = 1.5;
export const NUDGE_THRESHOLD_S = 0.3;
export const SETTLED_THRESHOLD_S = 0.1;
export const NUDGE_RATE = 0.05;

export type PartyCorrection =
  | { action: 'none' }
  | { action: 'seek'; to: number }
  | { action: 'rate'; rate: number };

/**
 * Decide como alinhar este vídeo com a sala.
 * `drift` = posição real − posição esperada (positivo: está na frente).
 * Pequena deriva é corrigida acelerando ou freando de leve; grande vira seek.
 */
/** Segundos à frente exigidos antes de tocar. Quem tem internet lenta espera; quem tem rápida segue a sala. */
export const BUFFER_CUSHION_S = 2;

export interface MediaSpan {
  start: number;
  end: number;
}

export function spansFromBuffered(buffered: { length: number; start(index: number): number; end(index: number): number }): MediaSpan[] {
  const spans: MediaSpan[] = [];
  for (let index = 0; index < buffered.length; index += 1) {
    spans.push({ start: buffered.start(index), end: buffered.end(index) });
  }
  return spans;
}

/** O instante está num trecho já baixado, com folga à frente ou até o fim do arquivo. */
export function spanCovers(spans: readonly MediaSpan[], time: number, duration: number, cushion: number): boolean {
  const tail = Number.isFinite(duration) && duration > 0 ? Math.max(0, duration - time) : cushion;
  const need = Math.min(cushion, Math.max(tail, 0.2));
  return spans.some((span) => span.start - 0.05 <= time && span.end - time >= need);
}

export type PartyPlayback = PartyCorrection | { action: 'wait' };

/**
 * Cada pessoa baixa no próprio ritmo. O relógio da sala não puxa ninguém
 * para um ponto que a internet dessa pessoa ainda não tem.
 * Conexão rápida alinha com a sala. Conexão lenta continua de onde o buffer
 * alcança e só salta quando o ponto da sala já está baixado.
 */
export function planBufferedPlayback(
  drift: number,
  playing: boolean,
  expected: number,
  currentTime: number,
  currentRate: number,
  spans: readonly MediaSpan[],
  duration: number,
  baseRate = 1,
  cushion = BUFFER_CUSHION_S,
): PartyPlayback {
  const hold = playing ? cushion : 0.2;
  if (!spanCovers(spans, expected, duration, hold)) {
    if (playing && spanCovers(spans, currentTime, duration, cushion)) {
      return currentRate === baseRate ? { action: 'none' } : { action: 'rate', rate: baseRate };
    }
    return { action: 'wait' };
  }
  return planCorrection(drift, playing, expected, currentRate, baseRate);
}

export function planCorrection(
  drift: number,
  playing: boolean,
  expected: number,
  currentRate: number,
  baseRate = 1,
): PartyCorrection {
  const abs = Math.abs(drift);
  if (!playing) {
    if (abs > 0.25) return { action: 'seek', to: expected };
    return currentRate === baseRate ? { action: 'none' } : { action: 'rate', rate: baseRate };
  }
  if (abs > SEEK_THRESHOLD_S) return { action: 'seek', to: expected };
  if (abs > NUDGE_THRESHOLD_S) {
    const rate = Number((baseRate * (drift > 0 ? 1 - NUDGE_RATE : 1 + NUDGE_RATE)).toFixed(3));
    return rate === currentRate ? { action: 'none' } : { action: 'rate', rate };
  }
  if (abs < SETTLED_THRESHOLD_S && currentRate !== baseRate) return { action: 'rate', rate: baseRate };
  return { action: 'none' };
}

export function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}
