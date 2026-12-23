import type { StremioMeta, StremioVideo } from './stremio/types.ts';

export interface SeriesEpisode {
  id: string;
  title: string;
  season: number;
  episode: number;
  overview?: string;
  thumbnail?: string;
  seasonPoster?: string;
  released?: string;
  /** Texto cru do addon, como `63 min` ou `1h 3m`. */
  runtime?: string;
  /** Nota do episódio, quando o addon manda. */
  rating?: string;
}

export interface TitleShape {
  kind: 'movie' | 'series';
  background?: string;
  poster?: string;
  logo?: string;
  imdbRating?: string;
  ageRating?: string;
  /** `releaseInfo` do addon, como `2024` ou `2019–2023`. */
  year?: string;
  /** Texto cru, como `1h 52min` ou `112 min`. */
  runtime?: string;
  genres?: string[];
  description?: string;
  /** Idioma original do título, como `en` (o catálogo de fábrica manda). */
  language?: string;
  episodes: SeriesEpisode[];
}

/** Série, anime ou TV. Filme não entra aqui. */
export function isSeriesType(type: string | undefined): boolean {
  return type === 'series' || type === 'anime' || type === 'tv';
}

/** ID de episódio do Stremio, como `tt123:1:2` ou `tmdb:99:1:2`. */
export function isEpisodeId(id: string): boolean {
  return /:\d+:\d+$/.test(id);
}

export function seasonNumbers(episodes: SeriesEpisode[]): number[] {
  return [...new Set(episodes.map((episode) => episode.season))].sort((a, b) => a - b);
}

export function seasonName(season: number): string {
  return season === 0 ? 'Especiais' : `Temporada ${season}`;
}

export function episodeCode(episode: Pick<SeriesEpisode, 'season' | 'episode'>): string {
  return `T${episode.season} E${episode.episode}`;
}

/** Linha do episódio aberto, como `S1 E3 - The Buys`. */
export function episodeHeading(episode: Pick<SeriesEpisode, 'season' | 'episode' | 'title'>): string {
  return `S${episode.season} E${episode.episode} - ${episode.title}`;
}

/** O episódio seguinte na ordem da ficha, ou null no último. */
export function nextEpisode(episodes: SeriesEpisode[], currentId: string | null | undefined): SeriesEpisode | null {
  if (!currentId) return null;
  const index = episodes.findIndex((episode) => episode.id === currentId);
  if (index < 0 || index + 1 >= episodes.length) return null;
  return episodes[index + 1] ?? null;
}

/** O seguinte a partir de `S1 E1` no título, quando o id do episódio não bate com a ficha. */
export function nextEpisodeByTitle(episodes: SeriesEpisode[], title: string): SeriesEpisode | null {
  const match = /S(\d+)\s*E(\d+)/i.exec(title);
  if (!match) return null;
  const season = Number(match[1]);
  const episode = Number(match[2]);
  const index = episodes.findIndex((item) => item.season === season && item.episode === episode);
  if (index < 0) return null;
  return episodes[index + 1] ?? null;
}

/** Separa `Série — S1 E8 - RICO` em código e nome do episódio. */
export function splitWatchTitle(title: string): { kicker: string; title: string } {
  const match = /(?:^| — )(S\d+ E\d+) - (.+)$/.exec(title);
  if (!match?.[1] || !match[2]) return { kicker: '', title };
  return { kicker: match[1], title: match[2] };
}

const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

/** Data curta do card, como `2 jun 2002`. */
export function episodeDate(value: string | undefined): string {
  if (!value) return '';
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return value.trim();
  const month = MONTHS[Number(match[2]) - 1];
  if (!month) return value.trim();
  return `${Number(match[3])} ${month} ${match[1]}`;
}

function formatHours(hours: number, minutes: number): string {
  if (hours <= 0 && minutes <= 0) return '';
  if (hours <= 0) return `${minutes}m`;
  if (minutes <= 0) return `${hours}h`;
  return `${hours}h ${minutes}m`;
}

/** `63 min` vira `1h 3m`. `58 min` vira `58m`. */
export function episodeRuntime(value: string | undefined): string {
  if (!value) return '';
  const trimmed = value.trim();
  const hoursMinutes = /^(\d+)\s*h(?:\s*(\d+)\s*m(?:in)?)?$/i.exec(trimmed);
  if (hoursMinutes) return formatHours(Number(hoursMinutes[1]), hoursMinutes[2] ? Number(hoursMinutes[2]) : 0);
  const minutesOnly = /^(\d+)\s*(?:min|m)?$/i.exec(trimmed);
  if (!minutesOnly) return trimmed;
  const total = Number(minutesOnly[1]);
  return formatHours(Math.floor(total / 60), total % 60);
}

/** Nota de 0 a 10 com uma casa, como `7.0`. */
export function episodeRating(value: string | undefined): string {
  if (!value) return '';
  const match = /(\d+(?:[.,]\d+)?)/.exec(value);
  if (!match) return '';
  const score = Number(match[1].replace(',', '.'));
  if (!Number.isFinite(score) || score <= 0 || score > 10) return '';
  return score.toFixed(1);
}

function seasonPosterList(meta: StremioMeta): string[] {
  const raw = meta.app_extras?.seasonPosters;
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === 'string' && /^https?:\/\//i.test(item));
}

function ageLabel(meta: StremioMeta): string {
  if (meta.ageRating) return meta.ageRating;
  const value = meta.app_extras?.certification;
  return typeof value === 'string' ? value.trim().slice(0, 20) : '';
}

function episodeNumbers(video: StremioVideo): { season: number; episode: number } | null {
  if (typeof video.season === 'number' && typeof video.episode === 'number') {
    return { season: video.season, episode: video.episode };
  }
  const match = /:(\d+):(\d+)$/.exec(video.id);
  if (!match) return null;
  return { season: Number(match[1]), episode: Number(match[2]) };
}

/** Filme fica sem episódios. Série guarda temporada e episódio, na ordem. */
export function shapeFromMeta(meta: StremioMeta): TitleShape {
  const seen = new Set<string>();
  const episodes: SeriesEpisode[] = [];
  for (const video of meta.videos ?? []) {
    const numbers = episodeNumbers(video);
    if (!numbers || seen.has(video.id)) continue;
    seen.add(video.id);
    episodes.push({
      id: video.id,
      title: video.title?.trim() || `Episódio ${numbers.episode}`,
      season: numbers.season,
      episode: numbers.episode,
      ...(video.overview ? { overview: video.overview } : {}),
      ...(video.thumbnail ? { thumbnail: video.thumbnail } : {}),
      ...(video.seasonPoster ? { seasonPoster: video.seasonPoster } : {}),
      ...(video.released ? { released: video.released } : {}),
      ...(video.runtime ? { runtime: video.runtime } : {}),
      ...(video.rating ? { rating: video.rating } : {}),
    });
  }
  const posters = seasonPosterList(meta);
  for (const episode of episodes) {
    if (episode.seasonPoster || episode.season < 1) continue;
    const fallback = posters[episode.season - 1];
    if (fallback) episode.seasonPoster = fallback;
  }
  episodes.sort((a, b) => a.season - b.season || a.episode - b.episode);
  const kind = isSeriesType(meta.type) || episodes.length > 0 ? 'series' : 'movie';
  const genres = (meta.genres ?? []).map((genre) => genre.trim()).filter(Boolean);
  const description = meta.description?.trim();
  return {
    kind,
    ...(meta.background ? { background: meta.background } : {}),
    ...(meta.poster ? { poster: meta.poster } : {}),
    ...(meta.logo ? { logo: meta.logo } : {}),
    ...(meta.imdbRating ? { imdbRating: meta.imdbRating } : {}),
    ...(ageLabel(meta) ? { ageRating: ageLabel(meta) } : {}),
    ...(meta.releaseInfo?.trim() ? { year: meta.releaseInfo.trim() } : {}),
    ...(meta.runtime?.trim() ? { runtime: meta.runtime.trim() } : {}),
    ...(genres.length ? { genres } : {}),
    ...(description ? { description } : {}),
    ...(meta.language?.trim() ? { language: meta.language.trim().toLowerCase() } : {}),
    episodes: kind === 'series' ? episodes : [],
  };
}
