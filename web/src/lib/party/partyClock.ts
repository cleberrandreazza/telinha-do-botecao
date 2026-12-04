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
    const rate = Number((baseRate * (drift > 0 ? 1 - NUDGE_RATE : 1 + NUDGE_RATE)).toFixed(2));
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
