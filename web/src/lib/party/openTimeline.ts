/**
 * Fases da abertura de um vídeo da Watch Party, numa linha só do registro (`abertura`),
 * para medir antes/depois (regra do docs/missao.md). Uma abertura por vez: começar outra
 * descarta a anterior sem registrar.
 */

import { partyLog } from './partyLog.ts';

type Clock = () => number;

export interface OpenTimeline {
  start(kind: string, clock?: Clock): void;
  mark(phase: string, detail?: Record<string, unknown>): void;
  /** Registra e encerra. Sem abertura em andamento, não faz nada. */
  finish(phase: string): void;
}

/** Abertura esquecida (vídeo nunca tocou) some depois disto. */
const STALE_MS = 10 * 60_000;

export function createOpenTimeline(log: (event: string, detail: Record<string, unknown>) => void = partyLog): OpenTimeline {
  let current: { kind: string; at: number; clock: Clock; phases: Record<string, number>; detail: Record<string, unknown> } | null = null;
  const alive = () => {
    if (current && current.clock() - current.at > STALE_MS) current = null;
    return current;
  };
  return {
    start(kind, clock = Date.now) {
      current = { kind, at: clock(), clock, phases: {}, detail: {} };
    },
    mark(phase, detail) {
      const open = alive();
      if (!open || phase in open.phases) return;
      open.phases[phase] = open.clock() - open.at;
      if (detail) Object.assign(open.detail, detail);
    },
    finish(phase) {
      const open = alive();
      if (!open) return;
      const total = open.clock() - open.at;
      current = null;
      log('abertura', { tipo: open.kind, totalMs: total, fasesMs: { ...open.phases, [phase]: total }, ...open.detail });
    },
  };
}

/** A abertura em andamento no app (controller marca o motor local; o player marca o resto). */
export const openTimeline = createOpenTimeline();
