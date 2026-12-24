import type { PartyCatalogQuery, PluginItem } from './plugins.ts';

/**
 * Animes a partir dos catálogos que já existem. O de fábrica não tem essa categoria: ela sai do
 * "por idioma" em japonês, só com o que é animação.
 */

/** O que interessa de um catálogo. */
export interface AnimeSource {
  key: string;
  name: string;
  genres: string[];
  load: (input?: PartyCatalogQuery) => Promise<PluginItem[]>;
}

/** Páginas seguidas sem nenhum anime antes de concluir que acabou. */
const MAX_EMPTY_PAGES = 4;

export function isAnimation(item: Pick<PluginItem, 'genres'>): boolean {
  return item.genres?.some((genre) => /^anima(tion|ção|cao)$/i.test(genre.trim())) ?? false;
}

/** Catálogo de um addon que já é só de anime. */
export function isAnimeCatalog(catalog: Pick<AnimeSource, 'key' | 'name'>): boolean {
  return /(^|\/)anime\//i.test(catalog.key) || /\banimes?\b/i.test(catalog.name);
}

/** Opção de idioma japonês do catálogo, se ele tiver uma. */
export function japaneseOption(genres: readonly string[]): string | null {
  return genres.find((genre) => /^(japanese|japon[eê]s)$/i.test(genre.trim())) ?? null;
}

/**
 * Só as animações do catálogo. Quem chama pagina pelo que recebeu (`skip` = itens já na tela);
 * o addon conta também os que ficaram de fora, então cada ponto da lista guarda o dele.
 */
export function animeLoader(load: AnimeSource['load'], genre: string): AnimeSource['load'] {
  const rawAt = new Map<number, number>([[0, 0]]);
  return async (input = {}) => {
    const shown = input.skip ?? 0;
    let raw = rawAt.get(shown) ?? shown;
    for (let page = 0; page < MAX_EMPTY_PAGES; page += 1) {
      const items = await load({ genre, ...(raw > 0 ? { skip: raw } : {}) });
      raw += items.length;
      const anime = items.filter(isAnimation);
      if (anime.length > 0 || items.length === 0) {
        rawAt.set(shown + anime.length, raw);
        return anime;
      }
    }
    return [];
  };
}
