/**
 * Áudio convertido para codecs que o Chromium do Linux não toca (AC3, E-AC3, DTS, TrueHD).
 *
 * Decisões puras, sem DOM. O relógio mestre é o <video>: o áudio vem de
 * `/a/<token>?track=N&start=S`, WebM/Opus contínuo cujo tempo 0 é `start` do filme.
 */
import type { FileAudioTrack } from './audioTracks.ts';

export const SYNC_TICK_MS = 250;
/** Saltos seguidos em menos que isto viram uma reabertura só. */
export const SEEK_GROUP_MS = 250;
/** Desvio até este valor (s) corrige pela velocidade; acima, reabre no ponto certo. */
export const SMALL_DRIFT_S = 0.35;
/** Desvio até este valor (s) não mexe em nada. */
export const DEAD_ZONE_S = 0.04;
/** Correção máxima da velocidade do áudio (4%). */
export const MAX_NUDGE = 0.04;
/** Espera antes de cada reabertura por desvio ou erro; depois da última, desiste. */
export const REOPEN_WAITS_MS = [0, 500, 1000, 2000, 4000];
/** Sem reabrir por este tempo, a conta de tentativas volta a zero. */
export const REOPEN_CALM_MS = 30_000;

/**
 * O conversor leva um instante para responder. Com o vídeo andando, o áudio é pedido de um ponto
 * à frente (s) e espera o vídeo chegar nele; sem isso nasceria sempre atrasado.
 */
export const FIRST_LEAD_S = 1;
const MIN_LEAD_S = 0.3;
const MAX_LEAD_S = 8;

/** Folga da próxima abertura, pelo tempo que esta levou para ter som. */
export function leadFromLatency(latencyMs: number): number {
  return Math.min(MAX_LEAD_S, Math.max(MIN_LEAD_S, (latencyMs / 1000) * 1.5 + 0.15));
}

/** Ms até o vídeo chegar ao começo do áudio (0 = já pode tocar). */
export function holdMs(videoTime: number, start: number, videoRate: number): number {
  return Math.max(0, ((start - videoTime) / (videoRate || 1)) * 1000);
}

const NEEDS_CONVERSION = new Set(['AC3', 'E-AC3', 'DTS', 'TrueHD']);

export type AudioRoute = { kind: 'native' } | { kind: 'converted'; track: number };

export function needsConversion(codec: string): boolean {
  return NEEDS_CONVERSION.has(codec);
}

/** Vale só para o gateway local, com o vídeo em /m/. */
export function isConvertibleSource(src: string): boolean {
  return /^http:\/\/127\.0\.0\.1:\d+\/m\//.test(src);
}

/** Rota da faixa escolhida (índice na lista de faixas do arquivo). */
export function audioRoute(tracks: ReadonlyArray<Pick<FileAudioTrack, 'codec'>>, index: number): AudioRoute {
  const track = tracks[index];
  return track && needsConversion(track.codec) ? { kind: 'converted', track: index } : { kind: 'native' };
}

/**
 * Posição da faixa na lista do navegador, que só traz as que ele toca. `null` quando as contagens
 * não batem ou a faixa precisa de conversão.
 */
export function playablePosition(tracks: ReadonlyArray<Pick<FileAudioTrack, 'codec'>>, index: number, listed: number): number | null {
  const playable = tracks.flatMap((track, position) => (needsConversion(track.codec) ? [] : [position]));
  const position = playable.indexOf(index);
  return playable.length === listed && position >= 0 ? position : null;
}

/** Troca `/m/<token>` por `/a/<token>` e põe a faixa e o início do filme. */
export function convertedAudioUrl(src: string, track: number, start: number): string {
  const url = new URL(src);
  url.pathname = url.pathname.replace(/^\/m\//, '/a/');
  url.search = '';
  url.searchParams.set('track', String(track));
  url.searchParams.set('start', Math.max(0, start).toFixed(3));
  return url.toString();
}

/** O áudio toca só com o vídeo tocando, sem fim e sem esperar dados. */
export function audioShouldPlay(paused: boolean, ended: boolean, stalled: boolean): boolean {
  return !paused && !ended && !stalled;
}

export type SyncAction = { kind: 'keep' | 'adjust'; rate: number } | { kind: 'reopen' };

/**
 * Compara o relógio do vídeo com o do áudio (`start` + tempo do <audio>).
 * Velocidade do áudio = velocidade do vídeo vezes a correção (até ±4%).
 */
export function syncAction(videoTime: number, audioTime: number, videoRate: number): SyncAction {
  const drift = videoTime - audioTime; // positivo: o áudio está atrasado
  const size = Math.abs(drift);
  if (size > SMALL_DRIFT_S) return { kind: 'reopen' };
  if (size <= DEAD_ZONE_S) return { kind: 'keep', rate: videoRate };
  const nudge = Math.max(-MAX_NUDGE, Math.min(MAX_NUDGE, drift * 0.25));
  return { kind: 'adjust', rate: videoRate * (1 + nudge) };
}

/** Ms que faltam para um grupo de saltos ficar quieto (0 = pode reabrir). */
export function quietWait(lastSeekAt: number, now: number): number {
  return Math.max(0, SEEK_GROUP_MS - (now - lastSeekAt));
}

export type ReopenStep = { giveUp: true } | { giveUp: false; wait: number; count: number };

/** Próxima tentativa de reabrir: espera crescente; desiste depois da última. */
export function reopenStep(count: number, lastAt: number, now: number): ReopenStep {
  const used = now - lastAt > REOPEN_CALM_MS ? 0 : count;
  if (used >= REOPEN_WAITS_MS.length) return { giveUp: true };
  return { giveUp: false, wait: REOPEN_WAITS_MS[used]!, count: used + 1 };
}
