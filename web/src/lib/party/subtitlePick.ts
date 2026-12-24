import { findSubtitleOffset, SPEECH_BIN_SECONDS, speechBins, type SubtitleCueTime } from './subtitleAutoSync.ts';

/**
 * Qual das legendas baixadas é a deste vídeo, antes do play. Trechos do miolo do filme são lidos
 * adiantado e comparados com todas as candidatas: a abertura quase só tem música, e é nela que
 * uma legenda de outra versão engana.
 */

export interface SubtitlePick {
  index: number;
  /** Fala da legenda em t aparece em `scale · t + offset`. */
  offset: number;
  scale: number;
  score: number;
  zScore: number;
}

export const PROBE_WINDOWS = 6;
export const PROBE_WINDOW_SECONDS = 90;
/** Áudio ouvido (s) para a 1ª conta e entre uma e outra: contar demais aumenta a chance de erro. */
export const PROBE_FIRST_SECONDS = 240;
export const PROBE_EVERY_SECONDS = 60;
const MIN_SCORE = 0.15;
const MIN_CUES = 15;
// Uma prova ou outra: as duas metades dos trechos, cada uma sozinha, dão o mesmo atraso; ou o
// pico se destaca muito. Só o destaque descartava metade dos acertos.
const HALVES_MIN_ZSCORE = 3.5;
const HALVES_AGREE_SECONDS = 0.5;
const ALONE_MIN_ZSCORE = 5;
const ALONE_MIN_PEAK_RATIO = 1.2;
/** Buraco (caixas de 0,1 s) que separa um trecho do outro. */
const WINDOW_GAP_BINS = 100;

/** Trechos alternados: 1º, 3º, 5º… de um lado, 2º, 4º, 6º… do outro. */
function splitWindows(levels: Map<number, number>): Array<Map<number, number>> {
  const halves = [new Map<number, number>(), new Map<number, number>()];
  let window = 0;
  let previous: number | null = null;
  for (const bin of [...levels.keys()].sort((a, b) => a - b)) {
    if (previous !== null && bin - previous > WINDOW_GAP_BINS) window += 1;
    halves[window % 2]!.set(bin, levels.get(bin)!);
    previous = bin;
  }
  return halves;
}

/** Onde ler: trechos espalhados entre 20% e 80% do filme. Vídeo curto demais: nenhum. */
export function probeWindows(duration: number): number[] {
  if (!(duration >= PROBE_WINDOWS * PROBE_WINDOW_SECONDS * 2)) return [];
  return Array.from({ length: PROBE_WINDOWS }, (_, i) => Math.round(duration * (0.2 + (0.6 * i) / (PROBE_WINDOWS - 1))));
}

/** A candidata que casa com o áudio, com o ajuste dela; `null` sem certeza. */
export function pickSubtitleByAudio(levels: Map<number, number>, candidates: ReadonlyArray<SubtitleCueTime[]>): SubtitlePick | null {
  if (levels.size * SPEECH_BIN_SECONDS < PROBE_FIRST_SECONDS) return null;
  const bins = speechBins(levels);
  const halves = splitWindows(levels).map(speechBins);
  let best: SubtitlePick | null = null;
  candidates.forEach((cues, index) => {
    const found = findSubtitleOffset(bins, cues);
    if (!found || found.score < MIN_SCORE || found.cues < MIN_CUES || found.score <= (best?.score ?? 0)) return;
    const alone = found.zScore >= ALONE_MIN_ZSCORE && found.score >= found.runnerUp * ALONE_MIN_PEAK_RATIO;
    const agree = () => found.zScore >= HALVES_MIN_ZSCORE && halves.every((half) => {
      const other = findSubtitleOffset(half, cues, { scales: [found.scale] });
      return other !== null && Math.abs(other.offset - found.offset) <= HALVES_AGREE_SECONDS;
    });
    // Velocidade diferente é rara, e foi nela que todas as escolhas erradas medidas caíram.
    if (found.scale === 1 ? !alone && !agree() : !alone || !agree()) return;
    best = { index, offset: found.offset, scale: found.scale, score: found.score, zScore: found.zScore };
  });
  return best;
}

export interface RoomTiming { url: string; offset: number; scale: number }

/** O que está em uso aqui mostra a mesma fala que o ajuste da sala? Diferença pequena não se nota. */
export function followsRoom(mine: RoomTiming | null, room: RoomTiming): boolean {
  return mine !== null && mine.url === room.url && mine.scale === room.scale && Math.abs(mine.offset - room.offset) <= 0.5;
}

/** Legenda já nos tempos do vídeo; falas que cairiam antes do começo saem. */
export function retimeCues<T extends SubtitleCueTime>(cues: readonly T[], { offset, scale }: { offset: number; scale: number }): T[] {
  return cues
    .map((cue) => ({ ...cue, start: Math.max(0, cue.start * scale + offset), end: cue.end * scale + offset }))
    .filter((cue) => cue.end > cue.start);
}
