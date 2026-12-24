/**
 * Quanto à frente da sala o player nativo mira ao alinhar. Ele espera parado no ponto até a sala
 * chegar, então a folga é o tempo de carregar. Com download mais lento que o filme, alinhar logo
 * só dá poucos segundos de vídeo e outro salto: aí mira mais longe e junta vídeo antes de voltar.
 */

/** Teto da folga: passar disto é tela parada demais. */
export const NATIVE_LEAD_MAX_S = 90;
/** Vídeo seguido que se tenta garantir depois de uma volta demorada. */
const RUN_S = 60;
/**
 * Saltos da sincronia neste intervalo até concluir que a internet não acompanha. Cobre dois ciclos
 * de espera longa: esquecer no meio gastava dois saltos curtos a cada volta.
 */
const CHASE_WINDOW_MS = 360_000;
const CHASE_SEEKS = 2;
const RATE_WINDOW_MS = 60_000;
const RATE_MIN_MS = 5_000;
/** Buffer folgado e parado de crescer está cheio, não lento. */
const FULL_AHEAD_S = 30;
const MAX_GAP_MS = 3_000;

/** Segundos de filme que chegam por segundo, e quantas vezes a sincronia já teve de saltar. */
export class NativeFillMeter {
  private samples: { at: number; ms: number; grew: number }[] = [];
  private last: { at: number; cacheEnd: number } | null = null;
  private seeks: number[] = [];

  add(now: number, timePos: number | null, cacheEnd: number | null | undefined): void {
    if (timePos === null || typeof cacheEnd !== 'number' || !Number.isFinite(cacheEnd)) return;
    const previous = this.last;
    this.last = { at: now, cacheEnd };
    if (!previous) return;
    const ms = now - previous.at;
    const grew = cacheEnd - previous.cacheEnd;
    if (ms <= 0 || ms > MAX_GAP_MS || grew < 0) return;
    if (grew < 0.05 && cacheEnd - timePos > FULL_AHEAD_S) return;
    this.samples.push({ at: now, ms, grew });
    while (this.samples.length > 0 && now - this.samples[0]!.at > RATE_WINDOW_MS) this.samples.shift();
  }

  /** Qualquer salto: a posição do buffer muda de lugar, o que foi medido continua valendo. */
  jumped(): void {
    this.last = null;
  }

  syncSeek(now: number): void {
    this.seeks = [...this.seeks.filter((at) => now - at < CHASE_WINDOW_MS), now];
  }

  chasing(now: number): boolean {
    return this.seeks.filter((at) => now - at < CHASE_WINDOW_MS).length >= CHASE_SEEKS;
  }

  /** `null` sem medição suficiente. */
  get rate(): number | null {
    const ms = this.samples.reduce((sum, sample) => sum + sample.ms, 0);
    if (ms < RATE_MIN_MS) return null;
    return (this.samples.reduce((sum, sample) => sum + sample.grew, 0) * 1_000) / ms;
  }
}

/** Folga (s) do próximo salto. `rate` já na velocidade da sala: abaixo de 1 o download não acompanha. */
export function nativeLeadSeconds(latencyS: number, rate: number | null, chasing: boolean): number {
  const latency = Number.isFinite(latencyS) ? Math.max(0, latencyS) : 0;
  if (!chasing || rate === null || rate >= 1) return Math.min(NATIVE_LEAD_MAX_S, latency);
  const speed = Math.max(0.05, rate);
  const wait = (RUN_S * (1 - speed)) / speed;
  return Math.min(NATIVE_LEAD_MAX_S, latency + wait);
}
