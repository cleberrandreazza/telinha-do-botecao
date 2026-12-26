/** Uns 8 filmes de falas: poucos MB. */
export const MEMORY_LIMIT = 20_000;

/**
 * Frases já traduzidas, enquanto o app estiver aberto. A tradução não depende do filme: sair da
 * sessão e voltar não traduz de novo. Cheia, solta as mais antigas.
 */
export function createTranslationMemory(limit = MEMORY_LIMIT) {
  const known = new Map<string, string>();
  return {
    has: (sentence: string) => known.has(sentence),
    get: (sentence: string) => known.get(sentence) ?? '',
    set(sentence: string, translated: string) {
      known.delete(sentence);
      known.set(sentence, translated);
      if (known.size > limit) known.delete(known.keys().next().value!);
    },
  };
}

/** Nada mais a traduzir: o vídeo já chegou inteiro e não sobrou trecho daqui até o fim. */
export function translationDone(chunk: [number, number] | null, ready: number, duration: number): boolean {
  return chunk === null && duration > 0 && ready >= duration;
}
