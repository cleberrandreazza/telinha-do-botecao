import { useCallback, useEffect, useRef, useState } from 'react';
import { SEEK_THRESHOLD_S } from './partyClock.ts';
import {
  PENDING_SEEK_TIMEOUT_MS,
  armPendingSeek,
  pendingSeekExpired,
  reducePendingSeek,
  shouldHoldRoomSync,
  shouldPaintPlaybackTime,
  type PendingSeekLock,
} from './pendingSeek.ts';

/**
 * Trava otimista da barra de seek. O tempo clicado fica na tela
 * até o player confirmar o trecho, e a sincronia da sala não puxa o tempo antigo.
 */
export function usePendingSeek() {
  const lockRef = useRef<PendingSeekLock | null>(null);
  const timerRef = useRef<number | null>(null);
  const [pendingSeekTime, setPendingSeekTime] = useState<number | null>(null);
  const [isSeeking, setIsSeeking] = useState(false);

  const publish = useCallback((lock: PendingSeekLock | null) => {
    const shown = lock && !lock.confirmed ? lock.targetTime : null;
    const seeking = Boolean(lock && !lock.confirmed);
    setPendingSeekTime((prev) => (prev === shown ? prev : shown));
    setIsSeeking((prev) => (prev === seeking ? prev : seeking));
  }, []);

  const clearTimer = useCallback(() => {
    if (timerRef.current === null) return;
    window.clearTimeout(timerRef.current);
    timerRef.current = null;
  }, []);

  const drop = useCallback(() => {
    lockRef.current = null;
    clearTimer();
    publish(null);
  }, [clearTimer, publish]);

  const schedule = useCallback((startedAt: number) => {
    clearTimer();
    const wait = Math.max(0, PENDING_SEEK_TIMEOUT_MS - (Date.now() - startedAt));
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      const lock = lockRef.current;
      if (!lock || pendingSeekExpired(lock, Date.now())) drop();
    }, wait);
  }, [clearTimer, drop]);

  const arm = useCallback((targetTime: number, committed: boolean) => {
    if (!Number.isFinite(targetTime)) return;
    const now = Date.now();
    const next = armPendingSeek(lockRef.current, targetTime, committed, now);
    lockRef.current = next;
    schedule(next.startedAt);
    publish(next);
  }, [publish, schedule]);

  const preview = useCallback((targetTime: number) => {
    arm(targetTime, false);
  }, [arm]);

  const commit = useCallback((targetTime: number) => {
    arm(targetTime, true);
  }, [arm]);

  const cancel = useCallback(() => {
    drop();
  }, [drop]);

  const observe = useCallback((reported: number, roomExpected?: number | null, settledEvent = false): boolean => {
    const now = Date.now();
    const current = lockRef.current;
    const next = reducePendingSeek(current, {
      reported: Number.isFinite(reported) ? reported : null,
      roomExpected,
      settledEvent,
      now,
    });
    if (next !== current) {
      lockRef.current = next;
      if (!next) clearTimer();
      publish(next);
    }
    return shouldPaintPlaybackTime(next, reported, now);
  }, [clearTimer, publish]);

  const holdRoomSync = useCallback((roomExpected: number): boolean => {
    const now = Date.now();
    const lock = lockRef.current;
    if (lock && pendingSeekExpired(lock, now)) {
      drop();
      return false;
    }
    return shouldHoldRoomSync(lock, roomExpected, now);
  }, [drop]);

  /** Eco da sala num ponto que não é o clique nem a origem: outra pessoa buscou. */
  const noteRoomAnchor = useCallback((position: number) => {
    const lock = lockRef.current;
    if (!lock || !Number.isFinite(position)) return;
    const nearTarget = Math.abs(position - lock.targetTime) <= SEEK_THRESHOLD_S;
    const nearOrigin = Math.abs(position - lock.fromTime) <= SEEK_THRESHOLD_S;
    if (!nearTarget && !nearOrigin) drop();
  }, [drop]);

  useEffect(() => () => clearTimer(), [clearTimer]);

  return {
    pendingSeekTime,
    isSeeking,
    preview,
    commit,
    cancel,
    observe,
    holdRoomSync,
    noteRoomAnchor,
  };
}
