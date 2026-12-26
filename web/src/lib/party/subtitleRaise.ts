/** Quanto subir a legenda para ela sair de trás dos controles, em % da altura do vídeo (0 a 40). */
export function subtitleRaise(barHeight: number, videoHeight: number): number {
  if (!(barHeight > 0) || !(videoHeight > 0)) return 0;
  return Math.min(40, Math.round((barHeight / videoHeight) * 1000) / 10);
}

/** Mesmo tempo e curva dos painéis (`--dur-medium` e `--ease-out` no index.css). */
export const RAISE_MS = 320;
const [X1, Y1, X2, Y2] = [0.2, 0.8, 0.2, 1];
const bezier = (a: number, b: number, t: number) => 3 * a * t * (1 - t) ** 2 + 3 * b * t ** 2 * (1 - t) + t ** 3;

/** Altura da legenda `elapsed` ms depois de começar a ir de `from` para `to`. */
export function raiseAt(from: number, to: number, elapsed: number): number {
  if (elapsed >= RAISE_MS) return to;
  if (elapsed <= 0) return from;
  let low = 0;
  let high = 1;
  for (let step = 0; step < 20; step += 1) {
    const middle = (low + high) / 2;
    if (bezier(X1, X2, middle) < elapsed / RAISE_MS) low = middle;
    else high = middle;
  }
  return Math.round((from + (to - from) * bezier(Y1, Y2, low)) * 100) / 100;
}
