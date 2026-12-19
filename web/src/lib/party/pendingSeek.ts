import { SEEK_THRESHOLD_S } from './partyClock.ts';

/** A barra só solta quando o playhead está a menos de meio segundo do clique. */
export const PENDING_SEEK_TOLERANCE_S = 0.5;
/** Se o seek não confirmar, a trava cai e a sala volta a mandar. */
export const PENDING_SEEK_TIMEOUT_MS = 15_000;

export interface PendingSeekLock {
  /** Tempo clicado ou solto no arraste. A barra mostra este valor até confirmar. */
  targetTime: number;
  /** Playhead de onde o gesto saiu. Um `seeked` ainda nesse trecho não confirma. */
  fromTime: number;
  startedAt: number;
  /** O player já chegou no trecho novo. A barra volta a seguir o relógio. */
  confirmed: boolean;
  /** `false` enquanto o dedo ainda arrasta. A confirmação só vale depois do clique ou do pointerup. */
  committed: boolean;
  /** Enquanto verdadeiro, a sincronia da sala não puxa o vídeo de volta ao tempo antigo. */
  syncHeld: boolean;
}

export interface PendingSeekSample {
  reported: number | null;
  roomExpected?: number | null;
  /** `seeked` ou `playing` no trecho pedido. Sozinho não aceita o tempo antigo. */
  settledEvent?: boolean;
  now?: number;
}

export function displayedPlaybackTime(current: number, scrub: number | null, pendingSeekTime: number | null): number {
  if (scrub !== null && Number.isFinite(scrub)) return scrub;
  if (pendingSeekTime !== null && Number.isFinite(pendingSeekTime)) return pendingSeekTime;
  return current;
}

export function playbackNearTarget(reported: number, targetTime: number): boolean {
  return Number.isFinite(reported) && Number.isFinite(targetTime) && Math.abs(reported - targetTime) < PENDING_SEEK_TOLERANCE_S;
}

export function pendingSeekExpired(pending: PendingSeekLock, now: number): boolean {
  return now - pending.startedAt >= PENDING_SEEK_TIMEOUT_MS;
}

/**
 * O relógio da sala já absorveu o seek. Inclui o avanço da reprodução
 * entre o clique e a confirmação do servidor.
 */
export function roomCaughtSeek(pending: PendingSeekLock, roomExpected: number, now: number): boolean {
  if (!Number.isFinite(roomExpected)) return false;
  const elapsed = Math.max(0, (now - pending.startedAt) / 1000);
  const delta = roomExpected - pending.targetTime;
  return delta >= -SEEK_THRESHOLD_S && delta <= elapsed + SEEK_THRESHOLD_S;
}

export function armPendingSeek(
  previous: PendingSeekLock | null,
  targetTime: number,
  committed: boolean,
  now: number,
): PendingSeekLock {
  const sameGesture = previous !== null && !previous.confirmed && !pendingSeekExpired(previous, now);
  return {
    targetTime,
    fromTime: sameGesture ? previous.fromTime : targetTime,
    startedAt: now,
    confirmed: false,
    committed,
    syncHeld: true,
  };
}

function sampleConfirms(pending: PendingSeekLock, reported: number, settledEvent: boolean): boolean {
  if (!Number.isFinite(reported)) return false;
  if (playbackNearTarget(reported, pending.targetTime)) return true;
  if (!settledEvent) return false;
  const originGap = Math.abs(reported - pending.fromTime);
  const targetGap = Math.abs(reported - pending.targetTime);
  if (originGap + 0.25 < targetGap) return false;
  return targetGap < SEEK_THRESHOLD_S;
}

/**
 * Atualiza a trava com uma amostra do player.
 * Tempo antigo é ignorado. Perto do alvo, ou `seeked`/`playing` nesse trecho, a barra solta.
 * A sincronia da sala continua presa até o relógio remoto chegar no alvo, ou até o timeout.
 */
export function reducePendingSeek(pending: PendingSeekLock | null, sample: PendingSeekSample): PendingSeekLock | null {
  if (!pending) return null;
  const now = sample.now ?? Date.now();
  if (pendingSeekExpired(pending, now)) return null;

  let next = pending;
  const reported = sample.reported;
  if (
    !next.confirmed
    && next.committed
    && reported !== null
    && sampleConfirms(next, reported, sample.settledEvent === true)
  ) {
    next = { ...next, confirmed: true };
  }
  if (
    next.syncHeld
    && sample.roomExpected != null
    && Number.isFinite(sample.roomExpected)
    && roomCaughtSeek(next, sample.roomExpected, now)
  ) {
    next = { ...next, syncHeld: false };
  }
  if (next.confirmed && !next.syncHeld) return null;
  return next;
}

/** `false` enquanto a amostra ainda é o trecho anterior ao clique. */
export function shouldPaintPlaybackTime(pending: PendingSeekLock | null, reported: number, now = Date.now()): boolean {
  if (!pending || pendingSeekExpired(pending, now)) return true;
  if (!pending.committed && !pending.confirmed) return false;
  if (!Number.isFinite(reported)) return pending.confirmed;
  if (playbackNearTarget(reported, pending.targetTime)) return true;
  if (!pending.confirmed) return false;
  const originGap = Math.abs(reported - pending.fromTime);
  const targetGap = Math.abs(reported - pending.targetTime);
  return originGap + 0.25 >= targetGap;
}

/** A sala ainda descreve o trecho antigo: não dar seek de volta. */
export function shouldHoldRoomSync(pending: PendingSeekLock | null, roomExpected: number, now = Date.now()): boolean {
  if (!pending || pendingSeekExpired(pending, now) || !pending.syncHeld) return false;
  if (Number.isFinite(roomExpected) && roomCaughtSeek(pending, roomExpected, now)) return false;
  return true;
}
