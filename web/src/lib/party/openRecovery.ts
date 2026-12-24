/**
 * Abrir um vídeo pode falhar por motivo passageiro (rede trocando, ninguém enviando o arquivo
 * naquele minuto). Em vez de parar num erro, o app tenta de novo sozinho, com esperas crescentes.
 */
export const OPEN_RETRY_DELAYS_MS: readonly number[] = [3_000, 15_000, 45_000];

/** Tentar de novo não muda o resultado: fonte inválida, link recusado, disco cheio. */
const PERMANENT = /infoHash BitTorrent válido|HLS abre direto|a fonte respondeu 4\d\d|a fonte ignorou|muitos redirecionamentos|rede local|não pode ser buscado|usuário ou senha|precisa ser um|sem espaço no disco|os error 112|not enough space/i;

export function canRetryOpen(message: string): boolean {
  return !PERMANENT.test(message);
}

export function openErrorText(error: unknown): string {
  if (typeof error === 'string' && error) return error;
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string' && error.message) {
    return error.message;
  }
  return 'Não consegui abrir o vídeo neste computador.';
}

interface OpenWithRecovery<T> {
  start: () => Promise<T>;
  /** `false` quando a pessoa saiu ou escolheu outro vídeo: para na hora. */
  stillWanted: () => boolean;
  /** Cada falha. `recovering` diz se outra tentativa já está marcada. */
  onFailure: (message: string, recovering: boolean) => void;
  delays?: readonly number[];
  wait?: (ms: number) => Promise<void>;
}

/** Devolve o vídeo aberto, ou `null` quando desistiu ou o pedido deixou de valer. */
export async function openWithRecovery<T>({
  start,
  stillWanted,
  onFailure,
  delays = OPEN_RETRY_DELAYS_MS,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}: OpenWithRecovery<T>): Promise<T | null> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await start();
    } catch (error) {
      if (!stillWanted()) return null;
      const message = openErrorText(error);
      const recovering = attempt < delays.length && canRetryOpen(message);
      onFailure(message, recovering);
      if (!recovering) return null;
      await wait(delays[attempt]);
      if (!stillWanted()) return null;
    }
  }
}
