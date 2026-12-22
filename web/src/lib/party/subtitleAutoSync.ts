import { SUBTITLE_SCALES } from './subtitleOffset.ts';

// Sincronia automática da legenda: ouve o áudio enquanto o filme toca, marca onde há voz
// (caixas de 100 ms no tempo do filme) e alinha com os horários das falas da legenda.
// A fala que a legenda marca em t aparece no áudio em `scale · t + offset`
// (positivo = legenda depois), a mesma conta do ajuste manual e do mpv (sub-speed/sub-delay).

export interface SubtitleCueTime {
  start: number;
  end: number;
}

/** Tamanho da caixa da linha do tempo (s). */
export const SPEECH_BIN_SECONDS = 0.1;
/** 1ª tentativa de travar (s ouvidos). */
export const AUTO_SYNC_MIN_HEARD = 15;
/** Antes de travar, tenta de novo a cada (s ouvidos). */
export const AUTO_SYNC_RETRY_EVERY = 3;
/** Sem travar até aqui, avisa (e continua tentando). */
export const AUTO_SYNC_MAX_HEARD = 150;
/** Depois de travar, reavalia a cada (s ouvidos). */
export const AUTO_SYNC_TRACK_EVERY = 10;
/** Janela do acompanhamento: os últimos segundos ouvidos. */
export const AUTO_SYNC_TRACK_WINDOW = 120;
/** Busca estreita do acompanhamento (±s em volta do ajuste atual). */
export const AUTO_SYNC_TRACK_RANGE = 5;
/** De quanto em quanto tempo o acompanhamento testa todas as escalas de novo (s ouvidos). */
export const AUTO_SYNC_RESCALE_EVERY = 60;
/** Diferença mínima para o acompanhamento trocar o ajuste (s). */
export const AUTO_SYNC_TRACK_MIN_CHANGE = 0.3;

// Limiares iniciais: os logs da party servem para medir e recalibrar.
// Legenda de outro filme chega a ~1,3× o 2º pico; a certa, bem acima disso.
const MIN_SCORE = 0.25;
const MIN_PEAK_RATIO = 1.5;
const MIN_CUES = 15;
// Trava: resultado confiante e destacado (z) que se repete na tentativa seguinte, ou muito
// destacado de uma vez (escuta acumulada ao ligar a chave). Medido com áudio real
// (O Poderoso Chefão, remux 5.1): nas janelas curtas os picos errados ficaram em z ≤ 3,7;
// os certos passaram de 4 a partir de ~3 min de filme. A regra antiga (duas metades)
// vinha de simulação e nunca travava com áudio de verdade.
const LOCK_MIN_ZSCORE = 4;
// Recalibrado com dois filmes reais (O Poderoso Chefão e O Ódio, 26 casos com legendas certas,
// erradas e começos diferentes): nenhuma trava errada. Score absoluto alto não serve para
// travar: abertura com música sem falas dilui a correlação (0,12 com o ajuste já certo).
const LOCK_MIN_SCORE = 0.15;
const LOCK_PEAK_RATIO = 1.3;
/** Falas na janela para o 1º ajuste (o `confident` pede 15, que segura mais de 1 min). */
const LOCK_MIN_CUES = 6;
const LOCK_INSTANT_ZSCORE = 6;
const LOCK_AGREE_SECONDS = 0.3;
const LOCK_WINDOW_SECONDS = 600;
// Detector de voz: nível acima do mínimo local (±1 s). Fala sobe e desce em sílabas e
// pausas; música e ruído contínuos ficam perto do próprio mínimo. O piso global antigo
// marcava a música do casamento inteira como fala e o resultado desmoronava.
const LOCAL_WINDOW_BINS = 10;
const LOCAL_CONTRAST_DB = 6;
const SPEECH_MIN_DB = -55;
const RUNNER_UP_GAP_SECONDS = 1.5;
/** Escala ≠ 1 só ganha se for claramente melhor que a normal. */
const SCALE_WIN_RATIO = 1.15;
/**
 * Escala < 1 (legenda de 23,976/24 num arquivo de 25 fps) é rara: precisa vencer a normal
 * por muito mais. Com áudio real, foi ela que gerou as únicas travas erradas medidas.
 */
const INVERSE_SCALE_WIN_RATIO = 1.5;
/** Busca global: passo grosso (caixas) antes do refino de 0,1 s. */
const COARSE_STEP_BINS = 5;

const TIME = /(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/;

function parseTime(text: string): number | null {
  const match = TIME.exec(text.trim());
  if (!match) return null;
  const [, h, m, s, ms] = match;
  const seconds = Number(h ?? 0) * 3600 + Number(m) * 60 + Number(s) + Number(ms.padEnd(3, '0')) / 1000;
  return Number.isFinite(seconds) ? seconds : null;
}

/** Horários das falas de um SRT ou VTT. Cues inválidos são ignorados. */
export function parseSubtitleCues(text: string): SubtitleCueTime[] {
  const cues: SubtitleCueTime[] = [];
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const arrow = line.indexOf('-->');
    if (arrow < 0) continue;
    const start = parseTime(line.slice(0, arrow));
    const end = parseTime(line.slice(arrow + 3).trim().split(/\s+/)[0] ?? '');
    if (start === null || end === null || end <= start) continue;
    cues.push({ start, end });
  }
  return cues.sort((a, b) => a.start - b.start);
}

/**
 * Nível médio (dB) da faixa da voz (300–3400 Hz) num espectro do AnalyserNode.
 * Tudo em −Infinity (silêncio digital ou áudio bloqueado) → `null`.
 */
export function voiceBandDb(spectrumDb: ArrayLike<number>, sampleRate: number, fftSize: number): number | null {
  const binHz = sampleRate / fftSize;
  if (!(binHz > 0)) return null;
  const from = Math.max(0, Math.ceil(300 / binHz));
  const to = Math.min(spectrumDb.length - 1, Math.floor(3400 / binHz));
  let power = 0;
  let count = 0;
  for (let i = from; i <= to; i += 1) {
    const db = spectrumDb[i];
    count += 1;
    if (Number.isFinite(db)) power += 10 ** (db / 10);
  }
  if (count === 0 || power <= 0) return null;
  return 10 * Math.log10(power / count);
}

export interface SpeechTimeline {
  /** Nível em dB numa posição do filme. `null`/`-Infinity` = não ouvido (não vira silêncio). */
  addSample(mediaTime: number, levelDb: number | null): void;
  /** Segundos do filme que já têm medição. */
  heardSeconds(): number;
  /** Nível médio (dB) por caixa ouvida. Com `lastSeconds`, só as ouvidas por último. */
  levels(lastSeconds?: number): Map<number, number>;
}

export function createSpeechTimeline(): SpeechTimeline {
  const bins = new Map<number, { sum: number; count: number; heardAt: number }>();
  // Ordem em que cada caixa foi ouvida (não a posição no filme): seek não confunde a janela.
  let order = 0;
  return {
    addSample(mediaTime, levelDb) {
      if (!Number.isFinite(mediaTime) || mediaTime < 0) return;
      if (levelDb === null || !Number.isFinite(levelDb)) return;
      const bin = Math.floor(mediaTime / SPEECH_BIN_SECONDS);
      const current = bins.get(bin);
      if (current) {
        current.sum += levelDb;
        current.count += 1;
        current.heardAt = order;
      } else {
        order += 1;
        bins.set(bin, { sum: levelDb, count: 1, heardAt: order });
      }
    },
    heardSeconds: () => Math.round(bins.size * SPEECH_BIN_SECONDS * 10) / 10,
    levels(lastSeconds) {
      const since = lastSeconds === undefined ? -Infinity : order - lastSeconds / SPEECH_BIN_SECONDS;
      const result = new Map<number, number>();
      for (const [bin, { sum, count, heardAt }] of bins) if (heardAt > since) result.set(bin, sum / count);
      return result;
    },
  };
}

/** Voz (1) ou não (0) por caixa ouvida: acima do mínimo local (±1 s) e audível. */
export function speechBins(levels: Map<number, number>): Map<number, 0 | 1> {
  const result = new Map<number, 0 | 1>();
  for (const [bin, level] of levels) {
    let floor = level;
    for (let k = bin - LOCAL_WINDOW_BINS; k <= bin + LOCAL_WINDOW_BINS; k += 1) {
      const other = levels.get(k);
      if (other !== undefined && other < floor) floor = other;
    }
    result.set(bin, level > SPEECH_MIN_DB && level - floor > LOCAL_CONTRAST_DB ? 1 : 0);
  }
  return result;
}

export interface SubtitleOffsetResult {
  offset: number;
  /** Escala do framerate: `t' = scale · t + offset`. 1 = legenda do mesmo framerate. */
  scale: number;
  score: number;
  runnerUp: number;
  /** Quanto o pico se destaca dos outros offsets (desvios-padrão). */
  zScore: number;
  cues: number;
  confident: boolean;
  /** Melhor score de cada escala testada (para medir). */
  scaleScores: Array<{ scale: number; score: number }>;
}

export interface FindSubtitleOffsetOptions {
  /** ±s em volta de `center`. Padrão 60. */
  range?: number;
  /** Centro da busca (s). Padrão 0. */
  center?: number;
  scales?: number[];
  /** Busca em duas etapas (grossa + refino). Padrão: sim quando a busca é larga. */
  coarse?: boolean;
}

/**
 * Correlação de Pearson entre "tem voz" e "a legenda cobre", para cada escala × offset.
 * A fala que a legenda marca em t aparece no áudio em `scale · t + offset`.
 */
export function findSubtitleOffset(
  bins: Map<number, 0 | 1>,
  cues: SubtitleCueTime[],
  options: FindSubtitleOffsetOptions = {},
): SubtitleOffsetResult | null {
  const keys = [...bins.keys()].sort((a, b) => a - b);
  if (keys.length === 0 || cues.length === 0) return null;
  const rangeBins = Math.round((options.range ?? 60) / SPEECH_BIN_SECONDS);
  const centerBin = Math.round((options.center ?? 0) / SPEECH_BIN_SECONDS);
  const dMin = centerBin - rangeBins;
  const dMax = centerBin + rangeBins;
  const coarse = options.coarse ?? rangeBins > COARSE_STEP_BINS * 20;
  const scales = options.scales ?? [1, ...SUBTITLE_SCALES.map((item) => item.scale)];
  const first = keys[0] - dMax;
  const last = keys[keys.length - 1] - dMin;
  const speech = keys.map((key) => bins.get(key) ?? 0);
  const n = keys.length;
  let sx = 0;
  for (const value of speech) sx += value;
  const varX = n * sx - sx * sx;
  const cover = new Uint8Array(last - first + 1);

  const pearson = (d: number) => {
    let sy = 0;
    let sxy = 0;
    for (let i = 0; i < n; i += 1) {
      const y = cover[keys[i] - d - first];
      sy += y;
      if (y && speech[i]) sxy += 1;
    }
    const varY = n * sy - sy * sy;
    return varX > 0 && varY > 0 ? (n * sxy - sx * sy) / Math.sqrt(varX * varY) : 0;
  };

  const sweep = (scale: number) => {
    cover.fill(0);
    for (const cue of cues) {
      const from = Math.max(first, Math.floor((cue.start * scale) / SPEECH_BIN_SECONDS));
      const to = Math.min(last, Math.ceil((cue.end * scale) / SPEECH_BIN_SECONDS) - 1);
      for (let bin = from; bin <= to; bin += 1) cover[bin - first] = 1;
    }
    // Scores por offset (NaN = não calculado na busca grossa).
    const scores = new Float64Array(dMax - dMin + 1).fill(Number.NaN);
    const step = coarse ? COARSE_STEP_BINS : 1;
    let best = dMin;
    for (let d = dMin; d <= dMax; d += step) {
      scores[d - dMin] = pearson(d);
      if (scores[d - dMin] > scores[best - dMin]) best = d;
    }
    if (coarse) {
      const from = Math.max(dMin, best - step);
      const to = Math.min(dMax, best + step);
      for (let d = from; d <= to; d += 1) {
        if (Number.isNaN(scores[d - dMin])) scores[d - dMin] = pearson(d);
        if (scores[d - dMin] > scores[best - dMin]) best = d;
      }
    }
    return { scale, scores, best, score: scores[best - dMin] };
  };

  const sweeps = scales.map(sweep);
  const normal = sweeps.find((item) => item.scale === 1) ?? sweeps[0];
  let winner = normal;
  for (const item of sweeps) {
    if (item === normal) continue;
    const ratio = item.scale < 1 ? INVERSE_SCALE_WIN_RATIO : SCALE_WIN_RATIO;
    const beatsNormal = normal.score > 0 ? item.score >= normal.score * ratio : item.score > MIN_SCORE;
    if (beatsNormal && item.score > winner.score) winner = item;
  }

  const gap = Math.round(RUNNER_UP_GAP_SECONDS / SPEECH_BIN_SECONDS);
  let runnerUp = -1;
  let sum = 0;
  let sumSq = 0;
  let count = 0;
  for (let i = 0; i < winner.scores.length; i += 1) {
    const value = winner.scores[i];
    if (Number.isNaN(value) || Math.abs(i + dMin - winner.best) <= gap) continue;
    if (value > runnerUp) runnerUp = value;
    sum += value;
    sumSq += value * value;
    count += 1;
  }
  const mean = count > 0 ? sum / count : 0;
  const deviation = count > 1 ? Math.sqrt(Math.max(0, sumSq / count - mean * mean)) : 0;
  const zScore = deviation > 0 ? (winner.score - mean) / deviation : 0;
  const offset = Math.round(winner.best * SPEECH_BIN_SECONDS * 10) / 10;
  const audioStart = keys[0] * SPEECH_BIN_SECONDS;
  const audioEnd = (keys[n - 1] + 1) * SPEECH_BIN_SECONDS;
  const inWindow = cues.filter((cue) => cue.end * winner.scale + offset > audioStart && cue.start * winner.scale + offset < audioEnd).length;
  const score = winner.score;
  return {
    offset: Object.is(offset, -0) ? 0 : offset,
    scale: winner.scale,
    score,
    runnerUp,
    zScore,
    cues: inWindow,
    confident: score >= MIN_SCORE && score >= runnerUp * MIN_PEAK_RATIO && inWindow >= MIN_CUES,
    scaleScores: sweeps.map((item) => ({ scale: item.scale, score: item.score })),
  };
}

/**
 * 1º ajuste. Cada tentativa olha os últimos 10 min ouvidos; trava quando o resultado é
 * confiante e se repete na tentativa seguinte, ou de uma vez quando se destaca muito.
 */
export function createSubtitleLocker() {
  let previous: SubtitleOffsetResult | null = null;
  return {
    attempt(timeline: SpeechTimeline, cues: SubtitleCueTime[]): SubtitleOffsetResult | null {
      const levels = timeline.levels(LOCK_WINDOW_SECONDS);
      if (levels.size * SPEECH_BIN_SECONDS < AUTO_SYNC_MIN_HEARD) return null;
      const result = findSubtitleOffset(speechBins(levels), cues);
      const strong = result !== null
        && result.score >= LOCK_MIN_SCORE
        && result.score >= result.runnerUp * LOCK_PEAK_RATIO
        && result.cues >= LOCK_MIN_CUES
        && result.zScore >= LOCK_MIN_ZSCORE;
      if (!result || !strong) {
        previous = null;
        return null;
      }
      const agrees = previous !== null
        && previous.scale === result.scale
        && Math.abs(previous.offset - result.offset) <= LOCK_AGREE_SECONDS;
      previous = result;
      return agrees || result.zScore >= LOCK_INSTANT_ZSCORE ? result : null;
    },
  };
}

export interface SubtitleTimingState {
  offset: number;
  scale: number;
}

/**
 * Acompanhamento depois de travar: janela dos últimos segundos ouvidos, busca estreita em
 * volta do ajuste atual. Só propõe troca quando duas estimativas seguidas concordam.
 */
export function createSubtitleTracker(initial: SubtitleTimingState) {
  let applied = { ...initial };
  let pending: SubtitleTimingState | null = null;
  return {
    applied: () => ({ ...applied }),
    /** Devolve o novo ajuste a aplicar, ou `null` para manter. */
    update(timeline: SpeechTimeline, cues: SubtitleCueTime[], rescale: boolean): SubtitleTimingState | null {
      const bins = speechBins(timeline.levels(AUTO_SYNC_TRACK_WINDOW));
      const result = rescale
        ? findSubtitleOffset(bins, cues)
        : findSubtitleOffset(bins, cues, { range: AUTO_SYNC_TRACK_RANGE, center: applied.offset, scales: [applied.scale], coarse: false });
      if (!result?.confident) {
        pending = null;
        return null;
      }
      const differs = result.scale !== applied.scale || Math.abs(result.offset - applied.offset) >= AUTO_SYNC_TRACK_MIN_CHANGE;
      if (!differs) {
        pending = null;
        return null;
      }
      const agrees = pending !== null
        && pending.scale === result.scale
        && Math.abs(pending.offset - result.offset) <= 0.2;
      if (!agrees) {
        pending = { offset: result.offset, scale: result.scale };
        return null;
      }
      pending = null;
      applied = { offset: result.offset, scale: result.scale };
      return { ...applied };
    },
  };
}

const AUTO_SYNC_PREF_KEY = 'telinha-subtitle-autosync';

/** Chave "Sincronia automática": ligada por padrão. */
export function loadSubtitleAutoSyncPref(): boolean {
  try {
    return typeof localStorage === 'undefined' || localStorage.getItem(AUTO_SYNC_PREF_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function saveSubtitleAutoSyncPref(on: boolean): void {
  try {
    localStorage.setItem(AUTO_SYNC_PREF_KEY, on ? 'on' : 'off');
  } catch { /* sem armazenamento: vale só nesta sessão */ }
}
