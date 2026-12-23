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

/**
 * Deslocamento do relógio a partir de várias mensagens do servidor.
 * Uma amostra só oscilava com o atraso de entrega (servidor ocupado, rede):
 * a posição esperada pulava e o player saltava sem motivo. Atraso só faz a
 * amostra parecer menor, então a maior das últimas é a mais próxima do real.
 */
export class ServerOffsetFilter {
  private samples: number[] = [];
  private readonly size: number;

  constructor(size = 12) {
    this.size = size;
  }

  /** Acrescenta uma amostra e devolve o deslocamento (ms) a usar. */
  add(serverNowMs: number, clientNowMs: number, rttMs: number | null): number {
    this.samples.push(serverNowMs - clientNowMs);
    if (this.samples.length > this.size) this.samples.splice(0, this.samples.length - this.size);
    return estimateServerOffset(Math.max(...this.samples), 0, rttMs);
  }
}

/**
 * Relógio do servidor pelo heartbeat: cada resposta traz a hora dele e o tempo de ida e
 * volta daquela mesma mensagem. Vale a amostra mais rápida, que erra no máximo metade do RTT.
 * Amostra que não cabe nessa margem quer dizer que o relógio deste PC mudou: recomeça dela.
 */
export class HeartbeatClock {
  private samples: { offset: number; rtt: number }[] = [];
  private readonly size: number;

  constructor(size = 12) {
    this.size = size;
  }

  /** Deslocamento (ms) a somar em `Date.now()`, ou `null` sem nenhuma amostra. */
  get offsetMs(): number | null {
    return this.best()?.offset ?? null;
  }

  add(serverNowMs: number, clientNowMs: number, rttMs: number): void {
    const sample = { offset: estimateServerOffset(serverNowMs, clientNowMs, rttMs), rtt: rttMs };
    const best = this.best();
    if (best && Math.abs(sample.offset - best.offset) > (sample.rtt + best.rtt) / 2 + CLOCK_STEP_SLACK_MS) this.samples = [];
    this.samples.push(sample);
    if (this.samples.length > this.size) this.samples.shift();
  }

  reset(): void {
    this.samples = [];
  }

  private best(): { offset: number; rtt: number } | null {
    return this.samples.reduce<{ offset: number; rtt: number } | null>((a, b) => (a && a.rtt <= b.rtt ? a : b), null);
  }
}

const CLOCK_STEP_SLACK_MS = 250;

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

/** Mesma régua do `mediaBuffered`: readyState 4 com dados aqui já toca. O HLS (VHS) só baixa um segmento antes do 1º play. */
export function playableHere(spans: readonly MediaSpan[], currentTime: number, duration: number, cushion: number, readyState: number): boolean {
  return spanCovers(spans, currentTime, duration, readyState >= 4 ? Math.min(cushion, 0.2) : cushion);
}

/** Longe assim, o buffer daqui não alcança a sala: tem que pedir o trecho dela. */
export const RESYNC_DRIFT_S = 8;

export type PartyPlayback = PartyCorrection | { action: 'wait' } | { action: 'resync' };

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
  readyState = 0,
): PartyPlayback {
  // Alguns contêineres (MKV no Chromium) dizem que há dados para tocar
  // (readyState >= 3) e reportam `buffered` vazio até o vídeo tocar ou saltar.
  // Esperar pelo buffer aí trava para sempre em 0:00: segue o relógio da sala.
  if (spans.length === 0 && readyState >= 3) return planCorrection(drift, playing, expected, currentRate, baseRate);
  const hold = playing ? cushion : 0.2;
  if (!spanCovers(spans, expected, duration, hold)) {
    if (spans.length > 0 && Math.abs(drift) > (playing ? RESYNC_DRIFT_S : 0.25)) return { action: 'resync' };
    if (playing && playableHere(spans, currentTime, duration, cushion, readyState)) {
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

/** Depois de um salto, outro salto só se a diferença for grande. */
export const SEEK_COOLDOWN_MS = 4_000;
/** Diferença que ainda justifica saltar dentro do intervalo acima. */
export const SEEK_COOLDOWN_MAX_DRIFT_S = 8;
/** Quanto um salto pode mirar à frente para compensar o tempo de carregar o trecho. */
export const SEEK_LEAD_MAX_S = 4;
/** Aceleração para alcançar a sala sem saltar de novo. */
export const CATCHUP_RATE = 0.1;

export interface SeekGuardState {
  drift: number;
  playing: boolean;
  expected: number;
  now: number;
  /** Último salto (do usuário ou da sincronia), em ms. 0 = nunca. */
  lastSeekAt: number;
  /** Quanto o último salto levou até voltar a tocar, em segundos. */
  seekLatencyS: number;
  currentRate: number;
  baseRate?: number;
  duration?: number;
  /** Teto da folga. O padrão serve a quem não espera parado no ponto. */
  leadMaxS?: number;
}

/**
 * Evita a perseguição: cada salto leva um tempo para carregar o trecho (torrent,
 * rede lenta). Nesse tempo a sala anda, o vídeo fica atrás de novo e a sincronia
 * saltava outra vez, sem fim. Agora o salto mira à frente pelo tempo medido de
 * carregamento, e logo depois de um salto a diferença pequena é corrigida acelerando.
 */
export function guardCorrectionSeek(decision: PartyPlayback, state: SeekGuardState): PartyPlayback {
  if (decision.action !== 'seek' || !state.playing) return decision;
  const baseRate = state.baseRate ?? 1;
  const abs = Math.abs(state.drift);
  const latency = Number.isFinite(state.seekLatencyS) ? Math.max(0, state.seekLatencyS) : 0;
  const cooldown = Math.max(SEEK_COOLDOWN_MS, latency * 2_000);
  if (state.lastSeekAt > 0 && state.now - state.lastSeekAt < cooldown && abs < SEEK_COOLDOWN_MAX_DRIFT_S) {
    const rate = Number((baseRate * (state.drift > 0 ? 1 - CATCHUP_RATE : 1 + CATCHUP_RATE)).toFixed(3));
    return rate === state.currentRate ? { action: 'none' } : { action: 'rate', rate };
  }
  const lead = Math.min(state.leadMaxS ?? SEEK_LEAD_MAX_S, latency) * baseRate;
  const target = decision.to + lead;
  const to = state.duration && Number.isFinite(state.duration) && state.duration > 0 ? Math.min(target, state.duration) : target;
  return { action: 'seek', to };
}
