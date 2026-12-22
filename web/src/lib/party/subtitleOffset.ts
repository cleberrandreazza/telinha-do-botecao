// Ajuste local de sincronia da legenda (cada pessoa ajusta a sua; não vai pelo signaling).
// Positivo = a legenda aparece depois (mesma semântica do `sub-delay` do mpv).

export const SUBTITLE_OFFSET_STEP = 0.5;
export const SUBTITLE_OFFSET_FINE = 0.1;
export const SUBTITLE_OFFSET_MAX = 60;

/** Soma o passo, arredonda a 0,1 s (sem deriva de float) e limita a ±60 s. */
export function nextSubtitleOffset(current: number, delta: number): number {
  const base = Number.isFinite(current) ? current : 0;
  const sum = Math.round((base + (Number.isFinite(delta) ? delta : 0)) * 10) / 10;
  const clamped = Math.min(SUBTITLE_OFFSET_MAX, Math.max(-SUBTITLE_OFFSET_MAX, sum));
  return Object.is(clamped, -0) ? 0 : clamped;
}

/** "+0,5 s", "−1,2 s", "0,0 s". */
export function formatSubtitleOffset(seconds: number): string {
  const value = Number.isFinite(seconds) ? Math.round(seconds * 10) / 10 : 0;
  const text = Math.abs(value).toFixed(1).replace('.', ',');
  if (value > 0) return `+${text} s`;
  if (value < 0) return `\u2212${text} s`;
  return `${text} s`;
}

export interface ShiftableCue {
  startTime: number;
  endTime: number;
}

/**
 * Escalas comuns de legenda feita para outro framerate: `t' = escala · t + offset`.
 * 24 ↔ 23,976 (0,1 %) fica de fora: em ~90 s de áudio não dá para medir.
 */
export const SUBTITLE_SCALES: ReadonlyArray<{ scale: number; label: string }> = [
  { scale: 25 / 23.976, label: '25→23,976' },
  { scale: 23.976 / 25, label: '23,976→25' },
  { scale: 25 / 24, label: '25→24' },
  { scale: 24 / 25, label: '24→25' },
];

/** Rótulo da escala; `null` para a escala normal. */
export function subtitleScaleLabel(scale: number): string | null {
  if (!Number.isFinite(scale) || Math.abs(scale - 1) < 1e-6) return null;
  const known = SUBTITLE_SCALES.find((item) => Math.abs(item.scale - scale) < 1e-6);
  return known?.label ?? `×${scale.toFixed(3).replace('.', ',')}`;
}

export interface SubtitleTiming {
  offset: number;
  scale: number;
}

/**
 * Aplica `escala · original + offset` nos cues, sempre a partir do tempo original guardado
 * no 1º toque. Voltar ao normal restaura exatamente, mesmo depois de cortar em 0.
 */
export function applyCueTiming<T extends ShiftableCue>(
  cues: ArrayLike<T> | null | undefined,
  timing: SubtitleTiming,
  originals: WeakMap<T, { start: number; end: number }>,
): void {
  if (!cues) return;
  const shift = Number.isFinite(timing.offset) ? timing.offset : 0;
  const scale = Number.isFinite(timing.scale) && timing.scale > 0 ? timing.scale : 1;
  for (let index = 0; index < cues.length; index += 1) {
    const cue = cues[index];
    if (!cue) continue;
    let original = originals.get(cue);
    if (!original) {
      original = { start: cue.startTime, end: cue.endTime };
      originals.set(cue, original);
    }
    const start = Math.max(0, original.start * scale + shift);
    const end = Math.max(start, original.end * scale + shift);
    // Ordem importa no TextTrackCue real: end antes de start ao avançar evita end < start transitório.
    if (start > cue.startTime) {
      cue.endTime = end;
      cue.startTime = start;
    } else {
      cue.startTime = start;
      cue.endTime = end;
    }
  }
}

/** Atalho só com deslocamento (escala normal). */
export function applyCueOffset<T extends ShiftableCue>(
  cues: ArrayLike<T> | null | undefined,
  offset: number,
  originals: WeakMap<T, { start: number; end: number }>,
): void {
  applyCueTiming(cues, { offset, scale: 1 }, originals);
}
