let nextSinal = 1;

export function readSinal(message: { sinal?: unknown } | null | undefined): number {
  if (!message) return 0;
  const raw = message.sinal;
  const n = typeof raw === 'number' ? raw : Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

export function stampSinal<T extends Record<string, unknown>>(message: T): T {
  if (readSinal(message) > 0) return message;
  const sinal = nextSinal++;
  return { ...message, sinal };
}

export function logSinal(site: string, sinal: number, detail: string): void {
  if (sinal > 0) {
    console.log(`[sinal#${sinal}] ${site}: ${detail}`);
    return;
  }
  console.log(`[${site}] ${detail}`);
}