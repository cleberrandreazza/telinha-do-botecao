/** Quanto subir a legenda para ela sair de trás dos controles, em % da altura do vídeo (0 a 40). */
export function subtitleRaise(barHeight: number, videoHeight: number): number {
  if (!(barHeight > 0) || !(videoHeight > 0)) return 0;
  return Math.min(40, Math.round((barHeight / videoHeight) * 1000) / 10);
}
