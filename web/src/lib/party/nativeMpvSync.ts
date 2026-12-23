/**
 * Sincronia do player nativo (libmpv) com o relógio da sala.
 *
 * Mesmas regras do player do navegador (partyClock): pausado, vai exato para a
 * posição da sala; tocando, deriva pequena corrige pela velocidade e grande vira
 * seek mirando à frente pelo tempo que o trecho leva para carregar. Logo depois
 * de um seek não salta de novo (torrent demora: saltar de novo era perseguir a sala).
 */
import { guardCorrectionSeek, planCorrection } from './partyClock.ts';

export interface NativeSyncInput {
  /** Estado da sala. */
  playing: boolean;
  ended: boolean;
  /** Estado do mpv. `null` enquanto o arquivo abre. */
  timePos: number | null;
  duration: number | null;
  buffering: boolean;
  paused: boolean;
  /** Posição esperada da sala agora, em segundos. */
  expected: number;
  now: number;
  /** Último seek pedido ao mpv (ms) e para onde. */
  lastSeekAt: number;
  lastSeekTarget: number | null;
  /** Quanto os seeks recentes levaram até voltar a tocar, em segundos. */
  seekLatencyS: number;
  /** Velocidade aplicada no mpv agora e a velocidade da sala. */
  currentSpeed: number;
  baseRate: number;
}

/** O que mandar ao mpv. `null` = não mexe. */
export interface NativeSyncPlan {
  pause: boolean | null;
  seek: number | null;
  speed: number | null;
}

/** Pausado, o mesmo seek não se repete antes disso (o mpv ainda está indo). */
export const NATIVE_PAUSED_SEEK_RETRY_MS = 3_000;
const SAME_TARGET_S = 0.25;

export function planNativeMpvSync(input: NativeSyncInput): NativeSyncPlan {
  const shouldPause = !input.playing || input.ended;
  const plan: NativeSyncPlan = {
    pause: input.paused !== shouldPause ? shouldPause : null,
    seek: null,
    speed: null,
  };
  const loaded = input.timePos !== null && Number.isFinite(input.timePos) && input.duration !== null && input.duration > 0;
  if (!loaded || !Number.isFinite(input.expected)) return plan;
  if (input.ended) {
    if (input.currentSpeed !== input.baseRate) plan.speed = input.baseRate;
    return plan;
  }
  // Sem dados (torrent carregando): mexer na posição só reinicia a espera.
  if (input.playing && input.buffering) return plan;

  const duration = input.duration ?? Number.POSITIVE_INFINITY;
  const expected = Math.min(Math.max(0, input.expected), duration);
  const drift = (input.timePos as number) - expected;
  const planned = planCorrection(drift, input.playing, expected, input.currentSpeed, input.baseRate);
  const decision = guardCorrectionSeek(planned, {
    drift,
    playing: input.playing,
    expected,
    now: input.now,
    lastSeekAt: input.lastSeekAt,
    seekLatencyS: input.seekLatencyS,
    currentRate: input.currentSpeed,
    baseRate: input.baseRate,
    duration,
  });
  if (decision.action === 'rate') plan.speed = decision.rate;
  if (decision.action === 'seek') {
    const repeating = !input.playing
      && input.lastSeekTarget !== null
      && Math.abs(input.lastSeekTarget - decision.to) <= SAME_TARGET_S
      && input.now - input.lastSeekAt < NATIVE_PAUSED_SEEK_RETRY_MS;
    if (!repeating) plan.seek = Math.max(0, decision.to);
  }
  return plan;
}

/**
 * O seek pendente chegou? Devolve a nova média do tempo de seek (s), ou `null`
 * se o mpv ainda não está tocando no ponto pedido.
 */
export function noteNativeSeekLanded(
  pending: { startedAt: number; target: number },
  status: { timePos: number | null; buffering: boolean },
  now: number,
  previousLatencyS: number,
): number | null {
  if (status.buffering || status.timePos === null || status.timePos < pending.target - 0.5) return null;
  const took = (now - pending.startedAt) / 1000;
  if (!(took >= 0 && took <= 15)) return previousLatencyS;
  // Média suave, como no player do navegador: um seek lento isolado não domina.
  return previousLatencyS > 0 ? previousLatencyS * 0.5 + took * 0.5 : took;
}

/** Entre uma tentativa e outra de retomar a leitura cortada. */
export const NATIVE_CUT_RETRY_MS = 3_000;

/**
 * O mpv avisa "fim" (`eof-reached`) também quando a leitura do arquivo falha no meio: um pedaço
 * do torrent que demora mais que o prazo do servidor local. Só é fim perto do fim do filme, ou
 * se a sala já chegou lá (arquivo que declara duração maior do que tem).
 */
export function nativeEndOf(
  status: { eof_reached: boolean; time_pos: number | null; duration: number | null },
  expected: number,
): 'none' | 'ended' | 'cut' {
  if (!status.eof_reached) return 'none';
  const { duration, time_pos: timePos } = status;
  if (duration === null || !(duration > 0) || timePos === null) return 'ended';
  const slack = Math.min(60, Math.max(20, duration * 0.01));
  const reached = Math.max(timePos, Number.isFinite(expected) ? expected : 0);
  return reached >= duration - slack ? 'ended' : 'cut';
}
