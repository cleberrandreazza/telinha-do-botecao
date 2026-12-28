/**
 * Decisões do fim do vídeo no player quando o iframe chega em ENDED antes de a
 * sala confirmar o seek/controle que o levou até o último segundo.
 */

/** Margem (s) para considerar que a sala está no fim, não no começo de um replay. */
export const ENDED_ROOM_MARGIN_S = 2;

export interface EndedReportInput {
  roomSeq: number;
  roomEnded: boolean;
  /** Último seq para o qual este player já enviou o aviso de fim. */
  lastEndedSeq: number | null;
}

/**
 * Seq a reportar como fim, ou null quando não há o que reenviar.
 * O primeiro aviso sai com o seq que a sala tinha no ENDED; se o servidor recusar
 * (chegou antes do eco do seek), o mesmo ENDED é reenviado quando o seq da sala
 * muda. Guarda o último seq enviado para não repetir o aviso na mesma sequência.
 */
export function endedReportSeq(input: EndedReportInput): number | null {
  if (input.roomEnded) return null;
  if (input.lastEndedSeq === input.roomSeq) return null;
  return input.roomSeq;
}

/**
 * A sala (pelo relógio dela) está perto do fim do vídeo? Num vídeo curto a margem
 * encolhe para metade da duração, para o começo de um replay não contar como fim.
 */
export function roomNearPlaybackEnd(position: number, duration: number, margin = ENDED_ROOM_MARGIN_S): boolean {
  if (!Number.isFinite(position) || !Number.isFinite(duration) || duration <= 0) return false;
  const window = Math.max(0, Math.min(margin, duration / 2));
  return position >= duration - window;
}

export interface PlaybackEndInput {
  playerEnded: boolean;
  roomPlaying: boolean;
  roomEnded: boolean;
  roomSeq: number;
  lastEndedSeq: number | null;
  /** Posição esperada da sala agora, já limitada à duração. */
  roomPosition: number;
  duration: number;
  margin?: number;
}

export interface PlaybackEndDecision {
  /** Player em ENDED com a sala ainda tocando perto do fim: não reiniciar nem buscar. */
  holdPlayer: boolean;
  /** Seq para reenviar o aviso de fim, ou null. */
  reportSeq: number | null;
}

/**
 * Decide o que fazer quando o player está (ou acabou de ficar) em ENDED.
 * Só segura/reenvia se a sala está no fim: durante um "Ver de novo" o eco chega
 * com a posição perto de zero e o player deve voltar a tocar normalmente.
 */
export function decidePlaybackEnd(input: PlaybackEndInput): PlaybackEndDecision {
  if (!input.playerEnded) return { holdPlayer: false, reportSeq: null };
  if (!roomNearPlaybackEnd(input.roomPosition, input.duration, input.margin)) {
    return { holdPlayer: false, reportSeq: null };
  }
  return {
    holdPlayer: input.roomPlaying,
    reportSeq: endedReportSeq({
      roomSeq: input.roomSeq,
      roomEnded: input.roomEnded,
      lastEndedSeq: input.lastEndedSeq,
    }),
  };
}
