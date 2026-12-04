/**
 * Manifest e respostas do protocolo de addons HTTP/JSON usado pelo Stremio.
 * O app não embute catálogo: só fala com a URL que a pessoa instalou.
 */

export interface StremioConfigField {
  key: string;
  type: string;
  title?: string;
  default?: string;
  required?: boolean;
  options?: string[];
}

export interface StremioCatalogExtra {
  name: string;
  isRequired?: boolean;
  options?: string[];
  optionsLimit?: number;
}

export interface StremioCatalogDef {
  type: string;
  id: string;
  name: string;
  extra?: StremioCatalogExtra[];
}

export interface StremioResource {
  name: string;
  types?: string[];
  idPrefixes?: string[];
}

export interface StremioBehaviorHints {
  configurable?: boolean;
  configurationRequired?: boolean;
  adult?: boolean;
  p2p?: boolean;
}

export interface StremioManifest {
  id: string;
  version: string;
  name: string;
  description: string;
  resources: StremioResource[];
  types: string[];
  catalogs: StremioCatalogDef[];
  config: StremioConfigField[];
  behaviorHints: StremioBehaviorHints;
  logo?: string;
  idPrefixes?: string[];
}

export interface StremioTrailer {
  source: string;
  type: string;
}

export interface StremioLink {
  name: string;
  category: string;
  url: string;
}

export interface StremioSubtitle {
  url: string;
  lang: string;
}

export interface StremioStream {
  url?: string;
  ytId?: string;
  infoHash?: string;
  externalUrl?: string;
  name?: string;
  title?: string;
  description?: string;
  subtitles?: StremioSubtitle[];
  fileIdx?: number;
  behaviorHints?: {
    bingeGroup?: string;
    notWebReady?: boolean;
    videoHash?: string;
    videoSize?: number;
    filename?: string;
  };
}

export interface StremioVideo {
  id: string;
  title?: string;
  released?: string;
  thumbnail?: string;
  seasonPoster?: string;
  season?: number;
  episode?: number;
  overview?: string;
  rating?: string;
  runtime?: string;
  streams?: StremioStream[];
}

export interface StremioMetaHints {
  defaultVideoId?: string;
  hasScheduledVideos?: boolean;
}

/** Objeto `metas[]` (catálogo) e `meta` (detalhe). */
export interface StremioMeta {
  id: string;
  type: string;
  name: string;
  poster?: string;
  posterShape?: 'poster' | 'square' | 'landscape';
  background?: string;
  logo?: string;
  description?: string;
  releaseInfo?: string;
  released?: string;
  runtime?: string;
  genres?: string[];
  imdbRating?: string;
  director?: string[];
  cast?: string[];
  country?: string;
  language?: string;
  website?: string;
  status?: string;
  ageRating?: string;
  trailers?: StremioTrailer[];
  links?: StremioLink[];
  videos?: StremioVideo[];
  behaviorHints?: StremioMetaHints;
  app_extras?: Record<string, unknown>;
}

export interface StremioCacheHints {
  cacheMaxAge?: number;
  staleRevalidate?: number;
  staleError?: number;
}

export interface StremioCatalogResponse extends StremioCacheHints {
  metas: StremioMeta[];
}

export interface StremioMetaResponse extends StremioCacheHints {
  meta: StremioMeta;
}

export interface StremioStreamResponse extends StremioCacheHints {
  streams: StremioStream[];
}

export interface StremioSubtitlesResponse {
  subtitles: StremioSubtitle[];
}

export interface StremioInstalled {
  kind: 'stremio';
  /** Sempre `{raiz}/manifest.json`, sem o segmento de configuração. */
  url: string;
  manifest: StremioManifest;
  config: Record<string, string>;
}
