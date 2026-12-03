/** Nível do microfone numa escala 0..1 em dB (-60 dB a 0 dB). Usado pelo medidor e pelo gate de voz. */
export function levelFromRms(rms: number): number {
  if (!(rms > 0)) return 0;
  const db = 20 * Math.log10(rms);
  return Math.min(1, Math.max(0, (db + 60) / 60));
}

/** Limiar manual (0..100, posição na barra) como nível 0..1. */
export function thresholdToLevel(percent: number): number {
  return Math.min(1, Math.max(0, percent / 100));
}

/** Margem acima do ruído de fundo (em nível 0..1, ~10 dB) para abrir o gate no modo automático. */
export const AUTO_GATE_MARGIN = 0.17;
/** Piso mínimo do limiar automático (~ -49 dB), para o gate não abrir com o silêncio da sala. */
export const AUTO_GATE_MIN = 0.18;

/** Acompanha o ruído de fundo: desce rápido, sobe devagar e só aprende o que não é voz. */
export function nextNoiseFloor(floor: number | null, level: number): number {
  if (floor === null || level < floor) return floor === null ? level : floor + (level - floor) * 0.3;
  if (level < floor + AUTO_GATE_MARGIN) return floor + (level - floor) * 0.01;
  return floor;
}

export function autoGateThreshold(floor: number | null): number {
  return Math.max(AUTO_GATE_MIN, (floor ?? 0) + AUTO_GATE_MARGIN);
}
