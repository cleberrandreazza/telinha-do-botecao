/**
 * Arquivo pesado demais para a internet de quem assiste. Nenhum salto alinha com a sala quem
 * baixa mais devagar do que o vídeo toca: em vez de tentar em silêncio, o player avisa.
 */
const WINDOW_MS = 60_000;
/** Antes disto pode ser só o começo do vídeo ou um salto. */
const MIN_OBSERVED_MS = 30_000;
const STARVED_SHARE = 0.35;
/** Duas leituras mais afastadas que isto não contam como tempo assistido (PC suspenso, sala pausada). */
const MAX_GAP_MS = 3_000;

/** Que parte do último minuto, com a sala tocando, este player passou carregando. */
export class StarvationMeter {
  private samples: { at: number; ms: number; starved: boolean }[] = [];
  private lastAt: number | null = null;

  add(now: number, roomPlaying: boolean, buffering: boolean): void {
    const gap = this.lastAt === null ? 0 : now - this.lastAt;
    this.lastAt = roomPlaying ? now : null;
    if (!roomPlaying || gap <= 0 || gap > MAX_GAP_MS) return;
    this.samples.push({ at: now, ms: gap, starved: buffering });
    while (this.samples.length > 0 && now - this.samples[0]!.at > WINDOW_MS) this.samples.shift();
  }

  get starved(): boolean {
    const total = this.samples.reduce((sum, sample) => sum + sample.ms, 0);
    const waiting = this.samples.reduce((sum, sample) => sum + (sample.starved ? sample.ms : 0), 0);
    return total >= MIN_OBSERVED_MS && waiting / total >= STARVED_SHARE;
  }

  reset(): void {
    this.samples = [];
    this.lastAt = null;
  }
}

/** Média do arquivo em Mbps; `null` sem tamanho ou duração. */
export function averageMbps(fileBytes: number, durationS: number): number | null {
  if (!(fileBytes > 0) || !(durationS > 0)) return null;
  return (fileBytes * 8) / durationS / 1_000_000;
}

export function mibpsToMbps(mibps: number): number {
  return (mibps * 1024 * 1024 * 8) / 1_000_000;
}

/** Aviso na tela, ou `null` quando o download acompanha (a espera tem outra causa). */
export function heavySourceNotice(needMbps: number | null, gotMbps: number): string | null {
  if (needMbps === null || gotMbps >= needMbps) return null;
  return `Este arquivo pede ${Math.round(needMbps)} Mbps e estão chegando ${Math.round(gotMbps)} Mbps. Escolham uma fonte menor para ficar em sincronia.`;
}
