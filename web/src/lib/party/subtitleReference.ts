import { SUBTITLE_SCALES } from './subtitleOffset.ts';
import type { SubtitleCueTime } from './subtitleAutoSync.ts';

/**
 * Sincronia da legenda baixada pela legenda do próprio arquivo.
 *
 * O índice (Cues) de um MKV feito no mkvmerge guarda o começo e a duração de cada fala das
 * legendas embutidas, do filme inteiro, em algumas centenas de KB. A tradução muda o texto,
 * não a hora em que as pessoas falam: comparar os horários dá o atraso e a velocidade certos
 * antes de o filme começar, sem ouvir o áudio (dublagem, música e torrent lento atrapalhavam).
 */

/** Folga (s) para uma fala da legenda contar como a mesma do arquivo. */
const MATCH_SECONDS = 0.4;
/** Atraso máximo procurado (s): mais que isso é outro corte do filme. */
const MAX_OFFSET_SECONDS = 180;
const VOTE_SECONDS = 0.1;
/** Parte das falas que precisa casar. Medido com 19 legendas reais de um filme: ver o teste. */
const MIN_MATCHED = 0.45;
/** O melhor ajuste precisa bater o segundo por esta razão. */
const MIN_RATIO = 1.5;
const MIN_CUES = 20;

export interface SubtitleAlignment {
  /** Fala da legenda em t aparece em `scale · t + offset`, como em `sub-speed`/`sub-delay`. */
  offset: number;
  scale: number;
  /** Parte (0 a 1) das falas que casam com uma do arquivo. */
  matched: number;
  /** Mesma conta no segundo melhor ajuste. */
  runnerUp: number;
  confident: boolean;
}

function nearest(sorted: Float64Array, value: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid]! < value) lo = mid + 1;
    else hi = mid;
  }
  const after = lo < sorted.length ? sorted[lo]! - value : Number.POSITIVE_INFINITY;
  const before = lo > 0 ? sorted[lo - 1]! - value : Number.NEGATIVE_INFINITY;
  return Math.abs(before) < Math.abs(after) ? before : after;
}

/** Acha o atraso e a velocidade que levam `cues` aos horários de `reference`. */
export function alignSubtitleCues(reference: readonly SubtitleCueTime[], cues: readonly SubtitleCueTime[]): SubtitleAlignment | null {
  if (reference.length < MIN_CUES || cues.length < MIN_CUES) return null;
  const starts = Float64Array.from(reference, (cue) => cue.start).sort();
  const bins = Math.round((2 * MAX_OFFSET_SECONDS) / VOTE_SECONDS) + 1;
  const candidates: Array<{ scale: number; offset: number; matched: number }> = [];

  for (const scale of [1, ...SUBTITLE_SCALES.map((item) => item.scale)]) {
    // Cada par (fala do arquivo, fala da legenda) vota no atraso que os juntaria.
    const votes = new Uint32Array(bins);
    let from = 0;
    for (const cue of cues) {
      const at = cue.start * scale;
      while (from < starts.length && starts[from]! < at - MAX_OFFSET_SECONDS) from += 1;
      for (let i = from; i < starts.length && starts[i]! <= at + MAX_OFFSET_SECONDS; i += 1) {
        votes[Math.round((starts[i]! - at + MAX_OFFSET_SECONDS) / VOTE_SECONDS)]! += 1;
      }
    }
    const smooth = (bin: number) => {
      let sum = 0;
      for (let k = bin - 3; k <= bin + 3; k += 1) sum += votes[k] ?? 0;
      return sum;
    };
    const taken: number[] = [];
    for (let pick = 0; pick < 2; pick += 1) {
      let best = -1;
      let score = -1;
      for (let bin = 0; bin < bins; bin += 1) {
        if (taken.some((other) => Math.abs(other - bin) * VOTE_SECONDS < 1.5)) continue;
        const value = smooth(bin);
        if (value > score) { best = bin; score = value; }
      }
      if (best < 0) break;
      taken.push(best);
      const coarse = best * VOTE_SECONDS - MAX_OFFSET_SECONDS;
      const errors = cues.map((cue) => nearest(starts, cue.start * scale + coarse)).filter((error) => Math.abs(error) <= MATCH_SECONDS).sort((a, b) => a - b);
      const offset = coarse + (errors[errors.length >> 1] ?? 0);
      const hits = cues.filter((cue) => Math.abs(nearest(starts, cue.start * scale + offset)) <= MATCH_SECONDS).length;
      candidates.push({ scale, offset, matched: hits / cues.length });
    }
  }
  candidates.sort((a, b) => b.matched - a.matched);
  const winner = candidates[0];
  if (!winner) return null;
  const runnerUp = candidates[1]?.matched ?? 0;
  return {
    offset: Math.round(winner.offset * 100) / 100,
    scale: winner.scale,
    matched: winner.matched,
    runnerUp,
    confident: winner.matched >= MIN_MATCHED && winner.matched >= runnerUp * MIN_RATIO,
  };
}
