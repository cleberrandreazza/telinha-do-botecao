/**
 * Sincronia do player nativo (libmpv) com o relógio da sala.
 *
 * Mesmas regras do player do navegador (partyClock): pausado, vai exato para a
 * posição da sala; tocando, deriva pequena corrige pela velocidade e grande vira
 * seek mirando à frente pelo tempo que o trecho leva para carregar. Logo depois
 * de um seek não salta de novo (torrent demora: saltar de novo era perseguir a sala).
 * Se o trecho chega antes da hora, espera parado a sala alcançar o ponto.
 */
import { NUDGE_THRESHOLD_S, SEEK_THRESHOLD_S, guardCorrectionSeek, planCorrection } from './partyClock.ts';
import { NATIVE_LEAD_MAX_S } from './nativeLead.ts';
import { VIDEO_LEAD_MAX_S } from './partyEntry.ts';

export interface NativeSyncInput {
  /** Estado da sala. */
  playing: boolean;
  ended: boolean;
  /** Estado do mpv. `null` enquanto o arquivo abre. */
  timePos: number | null;
  duration: number | null;
  /** Esperando dados, inclusive no meio de um seek (o mpv já informa o tempo do alvo antes de chegar). */
  buffering: boolean;
  /** Até onde (s) o mpv já tem dados à frente. */
  cacheEnd?: number | null;
  paused: boolean;
  /** Posição esperada da sala agora, em segundos. */
  expected: number;
  now: number;
  /** Último seek pedido ao mpv (ms) e para onde. */
  lastSeekAt: number;
  lastSeekTarget: number | null;
  /** Quanto aquele seek mirou à frente da sala (s). Ausente: seek da pessoa, folga desconhecida. */
  lastSeekLead?: number | null;
  /** Folga do próximo seek (`nativeLeadSeconds`), em segundos. */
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
/** Teto de um seek na média. */
const SEEK_LATENCY_MAX_S = 60;
/** Folga ao abrir o vídeo já no ponto da sala. */
const OPEN_LEAD_S = 2;

/** Onde o mpv deve abrir o vídeo. `null` = do começo. */
export function nativeStartPosition(room: { playing: boolean; ended: boolean; expected: number; baseRate: number }): number | null {
  if (room.ended || !Number.isFinite(room.expected) || room.expected < 1) return null;
  return room.expected + (room.playing ? OPEN_LEAD_S * room.baseRate : 0);
}

/** Folga do último seek que ainda resta: ela encolhe enquanto a sala anda. */
function remainingLead(input: NativeSyncInput): number {
  if (typeof input.lastSeekLead !== 'number') return VIDEO_LEAD_MAX_S * input.baseRate;
  const elapsed = Math.max(0, (input.now - input.lastSeekAt) / 1000) * input.baseRate;
  return Math.max(0, input.lastSeekLead - elapsed);
}

/** A sala mudou de ponto depois do seek em andamento: ele não serve mais. */
function seekIsStale(input: NativeSyncInput): boolean {
  if (input.lastSeekTarget === null) return false;
  const moved = input.expected - input.lastSeekTarget;
  const elapsed = Math.max(0, (input.now - input.lastSeekAt) / 1000) * input.baseRate;
  return moved < -(remainingLead(input) + SEEK_THRESHOLD_S) || moved > elapsed + SEEK_THRESHOLD_S;
}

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
  if (input.playing && input.buffering && !seekIsStale(input)) return plan;

  const duration = input.duration ?? Number.POSITIVE_INFINITY;
  const expected = Math.min(Math.max(0, input.expected), duration);
  const drift = (input.timePos as number) - expected;
  // Chegou antes da sala (a folga do seek sobrou): espera parado em vez de voltar e carregar de novo.
  if (input.playing && drift > NUDGE_THRESHOLD_S && landedAhead(input, drift)) {
    plan.pause = input.paused ? null : true;
    return plan;
  }
  const planned = planCorrection(drift, input.playing, expected, input.currentSpeed, input.baseRate);
  // O ponto da sala já está baixado: o seek é na hora, sem folga nem intervalo.
  const cached = drift < 0 && (input.cacheEnd ?? 0) >= expected + SEEK_THRESHOLD_S;
  const decision = guardCorrectionSeek(planned, {
    drift,
    playing: input.playing,
    expected,
    now: input.now,
    lastSeekAt: cached ? 0 : input.lastSeekAt,
    seekLatencyS: cached ? 0 : input.seekLatencyS,
    leadMaxS: NATIVE_LEAD_MAX_S,
    currentRate: input.currentSpeed,
    baseRate: input.baseRate,
    duration,
  });
  if (decision.action === 'rate') plan.speed = decision.rate;
  if (decision.action === 'seek') {
    const repeating = !input.playing
      && input.lastSeekTarget !== null
      && Math.abs(input.lastSeekTarget - decision.to) <= SAME_TARGET_S
      && (input.buffering || input.now - input.lastSeekAt < NATIVE_PAUSED_SEEK_RETRY_MS);
    if (!repeating) plan.seek = Math.max(0, decision.to);
  }
  return plan;
}

function landedAhead(input: NativeSyncInput, drift: number): boolean {
  if (input.lastSeekTarget === null || input.timePos === null) return false;
  const sinceTarget = input.timePos - input.lastSeekTarget;
  return drift <= remainingLead(input) + SEEK_THRESHOLD_S && sinceTarget >= -0.5 && sinceTarget <= SEEK_THRESHOLD_S * 2;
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
  const took = Math.min(SEEK_LATENCY_MAX_S, Math.max(0, (now - pending.startedAt) / 1000));
  // Média suave, como no player do navegador: um seek lento isolado não domina.
  return previousLatencyS > 0 ? previousLatencyS * 0.5 + took * 0.5 : took;
}

/** Entre uma tentativa e outra de retomar a leitura cortada. */
export const NATIVE_CUT_RETRY_MS = 3_000;
/** Retomadas por seek sem sucesso antes de reabrir o player. */
export const NATIVE_CUT_MAX_RETRIES = 5;

/**
 * O mpv avisa "fim" (`eof-reached`) também quando a leitura do arquivo falha no meio: um pedaço
 * do torrent que demora mais que o prazo do servidor local. Aí o tempo pula para o fim, então
 * vale a última posição que tocou de verdade desde o último seek (`lastPlayed`) ou o ponto da
 * sala (arquivo que declara duração maior do que tem). O alvo de um seek não prova nada.
 */
export function nativeEndOf(
  status: { eof_reached: boolean; time_pos: number | null; duration: number | null },
  expected: number,
  lastPlayed: number | null = status.time_pos,
): 'none' | 'ended' | 'cut' {
  if (!status.eof_reached) return 'none';
  const { duration } = status;
  // Sem duração e sem nada tocado, foi a abertura que falhou.
  if (duration === null || !(duration > 0)) return lastPlayed === null ? 'cut' : 'ended';
  const slack = Math.min(60, Math.max(20, duration * 0.01));
  const reached = Math.max(lastPlayed ?? 0, Number.isFinite(expected) ? expected : 0);
  return reached >= duration - slack ? 'ended' : 'cut';
}
