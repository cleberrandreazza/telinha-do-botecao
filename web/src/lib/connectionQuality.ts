/** Qualidade da conexão com a sala a partir da latência (RTT) da sinalização. */
export type PingLevel = 0 | 1 | 2 | 3 | 4;
export type PingTone = 'good' | 'warn' | 'bad' | 'idle';

export interface PingQuality {
  /** Barras acesas (0 = ainda sem medida). */
  level: PingLevel;
  tone: PingTone;
  label: string;
}

/** Amostras recentes mantidas para suavizar picos isolados. */
export const PING_WINDOW = 5;

/** Mediana das últimas amostras; ignora valores inválidos. */
export function smoothPing(samples: readonly number[]): number | null {
  const valid = samples.filter((n) => Number.isFinite(n) && n >= 0).slice(-PING_WINDOW);
  if (valid.length === 0) return null;
  const sorted = [...valid].sort((a, b) => a - b);
  return Math.round(sorted[Math.floor(sorted.length / 2)]);
}

export function classifyPing(ms: number | null | undefined): PingQuality {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return { level: 0, tone: 'idle', label: 'Medindo…' };
  if (ms < 80) return { level: 4, tone: 'good', label: 'Conectado' };
  if (ms < 150) return { level: 3, tone: 'good', label: 'Conectado' };
  if (ms < 300) return { level: 2, tone: 'warn', label: 'Conexão lenta' };
  return { level: 1, tone: 'bad', label: 'Conexão instável' };
}

export function formatPing(ms: number | null | undefined): string {
  return ms == null || !Number.isFinite(ms) ? '— ms' : `${Math.round(ms)} ms`;
}

export interface PeerPing {
  id: string;
  ms: number;
}

/**
 * Média do RTT até as pessoas conectadas. Recebe só `id -> ms` (o id da pessoa na sala): nenhum endereço
 * de rede passa por aqui. Ignora valores inválidos; `avgMs` é `null` sem nenhuma medida.
 */
export function averagePeerPing(rtts: Readonly<Record<string, number>>): { avgMs: number | null; peers: PeerPing[] } {
  const peers = Object.entries(rtts)
    .filter(([, ms]) => Number.isFinite(ms) && ms >= 0)
    .map(([id, ms]) => ({ id, ms: Math.round(ms) }))
    .sort((a, b) => b.ms - a.ms || a.id.localeCompare(b.id));
  if (peers.length === 0) return { avgMs: null, peers };
  const avgMs = Math.round(peers.reduce((sum, p) => sum + p.ms, 0) / peers.length);
  return { avgMs, peers };
}
