/**
 * Entrada numa sessão da Watch Party. Quem chega com o vídeo rolando vê a tela de
 * carregamento até estar no ponto da sala: o player salta um pouco à frente do relógio,
 * espera parado o trecho baixar e começa quando a sala alcança aquele ponto.
 * Só depois disso a sincronia normal (partyClock) assume. A entrada nunca manda comando.
 */
import { BUFFER_CUSHION_S, SEEK_THRESHOLD_S, playableHere, spanCovers, type MediaSpan } from './partyClock.ts';

/** Passou disto, entra com o que houver: ninguém fica preso no carregamento. */
export const ENTRY_LIMIT_MS = 20_000;
export const ENTRY_MAX_SEEKS = 3;
const FIRST_LEAD_S = 1;
const LEAD_MAX_S = 8;
/** `<video>` e mpv esperam parados no ponto: fonte lenta pode mirar bem à frente. */
export const VIDEO_LEAD_MAX_S = 20;
/** O trecho já está baixado: folga só para o salto em si. */
const LOADED_LEAD_S = 0.4;
/** Quanto a sala pode ter passado do ponto e ainda valer entrar ali. */
const BEHIND_S = 0.3;
const PAUSED_TOLERANCE_S = 0.25;
const EMBED_TOLERANCE_S = 0.5;
const EMBED_FIRST_LEAD_S = 0.5;
/** O iframe só acerta por tentativa: rede oscilando pede mais saltos que o `<video>`. */
const EMBED_MAX_SEEKS = 6;
/** O play do iframe demora um pouco: solta antes do ponto exato. */
const HOLD_RELEASE_S = 0.15;
/** Logo após o salto, o iframe ainda informa o tempo antigo. */
const EMBED_SETTLE_MS = 700;
/** Depois de um salto automático, play e pausa do iframe não são de ninguém: não vão para a sala. */
export const EMBED_QUIET_MS = 3_000;
/** O alinhamento gastou os saltos e não chegou: descansa antes de tentar de novo, em vez de saltar sem fim. */
export const EMBED_RESYNC_REST_MS = 20_000;
/** Play que o iframe ignorou é pedido de novo neste intervalo. */
export const EMBED_PLAY_RETRY_MS = 1_500;

export interface PartyEntryState {
  startedAt: number;
  seeks: number;
  seekAt: number;
  /** Quanto o último salto mirou à frente, em segundos. */
  lead: number;
  /** Iframe à frente da sala: parado até ela alcançar. */
  holding?: boolean;
  /** Folga do primeiro salto, quando já se sabe quanto um salto demora aqui. */
  firstLead?: number;
}

export type PartyEntryStep =
  | { action: 'wait' }
  | { action: 'seek'; to: number }
  | { action: 'enter'; aligned: boolean };

export type EmbedEntryStep = PartyEntryStep | { action: 'hold' } | { action: 'play' };

export interface PartyEntryInput {
  now: number;
  playing: boolean;
  ended: boolean;
  /** Posição da sala agora. */
  expected: number;
  currentTime: number;
  duration: number;
  spans: readonly MediaSpan[];
  seeking: boolean;
  readyState: number;
  baseRate: number;
}

interface PartyEntryResult {
  state: PartyEntryState;
  step: PartyEntryStep;
}

/** `firstLead`: folga já aprendida neste player, para não começar a medir do zero. */
export function startPartyEntry(now: number, firstLead = 0): PartyEntryState {
  return { startedAt: now, seeks: 0, seekAt: 0, lead: 0, firstLead };
}

/** Player com `<video>` (link, HLS, arquivo da sala). O vídeo fica pausado até `enter`. */
export function stepPartyEntry(state: PartyEntryState, input: PartyEntryInput): PartyEntryResult {
  const { now, playing, expected, currentTime, duration, spans, baseRate } = input;
  const enter = (aligned: boolean): PartyEntryResult => ({ state, step: { action: 'enter', aligned } });
  const wait: PartyEntryResult = { state, step: { action: 'wait' } };
  if (input.ended) return enter(true);
  if (now - state.startedAt >= ENTRY_LIMIT_MS) return enter(false);
  if (input.seeking) return wait;

  const drift = currentTime - expected;
  const loaded = playableHere(spans, currentTime, duration, playing ? BUFFER_CUSHION_S : 0.2, input.readyState)
    || (spans.length === 0 && input.readyState >= 3);
  const seek = (lead: number): PartyEntryResult => ({
    state: { ...state, seeks: state.seeks + 1, seekAt: now, lead },
    step: { action: 'seek', to: Math.min(expected + lead * baseRate, duration > 0 ? duration : Infinity) },
  });

  // Longe demais para ser a folga do próprio salto: entrada recém-aberta ou a sala mudou de ponto.
  const far = playing
    ? drift < -SEEK_THRESHOLD_S || drift > state.lead * baseRate + SEEK_THRESHOLD_S
    : Math.abs(drift) > PAUSED_TOLERANCE_S;
  if (far && (state.seeks === 0 || !playing || drift > 0)) return seek(playing ? Math.min(VIDEO_LEAD_MAX_S, Math.max(FIRST_LEAD_S, state.firstLead ?? 0)) : 0);
  if (!loaded) return wait;
  if (!playing) return enter(true);
  if (drift > 0.05) return wait;
  if (drift >= -BEHIND_S) return enter(true);
  if (state.seeks >= ENTRY_MAX_SEEKS) return enter(false);
  if (spanCovers(spans, expected + LOADED_LEAD_S, duration, BUFFER_CUSHION_S)) return seek(LOADED_LEAD_S);
  const took = state.seekAt > 0 ? (now - state.seekAt) / 1000 : 0;
  return seek(Math.min(VIDEO_LEAD_MAX_S, Math.max(FIRST_LEAD_S, took * 1.3)));
}

export interface EmbedEntryInput {
  now: number;
  roomPlaying: boolean;
  /** O iframe está tocando (não pausado nem carregando). */
  advancing: boolean;
  /** Ainda carregando o trecho do último salto. */
  busy?: boolean;
  expected: number;
  currentTime: number;
}

/**
 * YouTube e Vimeo: o iframe não diz o que já baixou nem espera parado. Toca coberto e sem som,
 * salta, e o atraso medido em cada salto vira a folga do próximo. Se passar da sala, para e espera.
 */
export function embedEntryStep(state: PartyEntryState, input: EmbedEntryInput): { state: PartyEntryState; step: EmbedEntryStep } {
  const { now, expected, currentTime } = input;
  const drift = currentTime - expected;
  if (now - state.startedAt >= ENTRY_LIMIT_MS) return { state, step: { action: 'enter', aligned: false } };
  const catchable = input.roomPlaying && drift <= LEAD_MAX_S;
  if (state.holding) {
    const released = { ...state, holding: false };
    if (!catchable) return embedEntryStep(released, input);
    if (drift > HOLD_RELEASE_S) return { state, step: { action: 'wait' } };
    return { state: released, step: { action: 'play' } };
  }
  // Sala pausada: só entra parado no ponto dela. Tocando, precisa estar andando para medir.
  if (input.busy || input.advancing !== input.roomPlaying || (state.seekAt > 0 && now - state.seekAt < EMBED_SETTLE_MS)) {
    return { state, step: { action: 'wait' } };
  }
  if (Math.abs(drift) <= EMBED_TOLERANCE_S) return { state, step: { action: 'enter', aligned: true } };
  if (catchable && drift > 0) return { state: { ...state, holding: true }, step: { action: 'hold' } };
  if (state.seeks >= EMBED_MAX_SEEKS) return { state, step: { action: 'enter', aligned: false } };
  const lead = !input.roomPlaying ? 0 : state.seeks === 0
    ? Math.min(LEAD_MAX_S, Math.max(EMBED_FIRST_LEAD_S, state.firstLead ?? 0))
    : Math.min(LEAD_MAX_S, Math.max(0, state.lead - drift));
  return {
    state: { ...state, seeks: state.seeks + 1, seekAt: now, lead },
    step: { action: 'seek', to: expected + lead },
  };
}

/** Player nativo (mpv): a sincronia já salta sozinha; aqui só decide quando mostrar. */
export function entryAligned(input: {
  playing: boolean;
  ended: boolean;
  expected: number;
  timePos: number | null;
  buffering: boolean;
}): boolean {
  if (input.ended) return true;
  if (input.timePos === null || input.buffering) return false;
  return Math.abs(input.timePos - input.expected) <= (input.playing ? SEEK_THRESHOLD_S : 0.5);
}
