/** Quantos títulos de cada catálogo entram no carrossel da home. */
export const TRENDING_HERO_COUNT = 4;

export interface HeroEntry<T> {
  lane: 'movie' | 'series';
  item: T;
}

export function isTrendingMoviesName(name: string): boolean {
  return name.trim().toLocaleLowerCase() === 'trending movies';
}

export function isTrendingSeriesName(name: string): boolean {
  return name.trim().toLocaleLowerCase() === 'trending series';
}

/**
 * Intercala os primeiros títulos de cada catálogo, preservando a ordem
 * original dentro de filmes e dentro de séries: filme, série, filme, série.
 */
export function trendingHero<T>(movies: readonly T[], series: readonly T[], count = TRENDING_HERO_COUNT): HeroEntry<T>[] {
  const movieSlice = movies.slice(0, count);
  const seriesSlice = series.slice(0, count);
  const hero: HeroEntry<T>[] = [];
  const length = Math.max(movieSlice.length, seriesSlice.length);
  for (let index = 0; index < length; index += 1) {
    const movie = movieSlice[index];
    const show = seriesSlice[index];
    if (movie) hero.push({ lane: 'movie', item: movie });
    if (show) hero.push({ lane: 'series', item: show });
  }
  return hero;
}

/** Tira da fileira os mesmos títulos que já estão no carrossel. */
export function withoutHeroItems<T extends { id: string }>(items: readonly T[], hiddenIds: ReadonlySet<string>): T[] {
  if (hiddenIds.size === 0) return items.slice();
  return items.filter((item) => !hiddenIds.has(item.id));
}
