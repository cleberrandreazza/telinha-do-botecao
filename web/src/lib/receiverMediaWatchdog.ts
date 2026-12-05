/**
 * Recepção parada no meio da live: a conexão segue "connected" (o STUN responde), mas não chega
 * mais nenhum pacote de vídeo nem de áudio. Visto num diagnóstico de 05/12: 10 min congelado,
 * sem PLI nem reconexão, até o ICE cair sozinho.
 *
 * Tela parada não conta: o transmissor nativo deixa de mandar vídeo quando nada muda, mas o áudio
 * (com silêncio inserido) continua. Por isso só dispara se o áudio vinha chegando e parou junto.
 */
export const RECEIVER_MEDIA_STALL_MS = 8000;
/** Intervalo mínimo entre duas reconexões automáticas do mesmo transmissor. */
export const RECEIVER_MEDIA_RETRY_MS = 30000;

export interface MediaWatchSample {
  at: number;
  ice: string;
  videoPackets: number;
  audioPackets: number;
}

export interface MediaWatchState {
  lastVideo: number;
  lastAudio: number;
  audioFlowed: boolean;
  /** Último instante em que algum pacote (vídeo ou áudio) chegou. */
  lastProgressAt: number;
  lastRetryAt: number | null;
}

export function initialMediaWatch(sample: MediaWatchSample): MediaWatchState {
  return {
    lastVideo: sample.videoPackets,
    lastAudio: sample.audioPackets,
    audioFlowed: false,
    lastProgressAt: sample.at,
    lastRetryAt: null,
  };
}

/** Atualiza o estado e diz se é hora de reconectar. */
export function stepMediaWatch(state: MediaWatchState, sample: MediaWatchSample): { state: MediaWatchState; reconnect: boolean } {
  const videoMoved = sample.videoPackets > state.lastVideo;
  const audioMoved = sample.audioPackets > state.lastAudio;
  // Contadores que voltaram (conexão nova com o mesmo id): recomeça do zero.
  const reset = sample.videoPackets < state.lastVideo || sample.audioPackets < state.lastAudio;
  const next: MediaWatchState = {
    lastVideo: sample.videoPackets,
    lastAudio: sample.audioPackets,
    audioFlowed: reset ? false : state.audioFlowed || audioMoved,
    lastProgressAt: videoMoved || audioMoved || reset ? sample.at : state.lastProgressAt,
    lastRetryAt: state.lastRetryAt,
  };
  const connected = sample.ice === 'connected' || sample.ice === 'completed';
  const stalled = connected
    && next.audioFlowed
    && sample.at - next.lastProgressAt >= RECEIVER_MEDIA_STALL_MS
    && (next.lastRetryAt === null || sample.at - next.lastRetryAt >= RECEIVER_MEDIA_RETRY_MS);
  if (stalled) next.lastRetryAt = sample.at;
  return { state: next, reconnect: stalled };
}
