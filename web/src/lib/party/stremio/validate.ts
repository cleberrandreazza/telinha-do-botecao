import type {
  StremioBehaviorHints,
  StremioCatalogDef,
  StremioCatalogResponse,
  StremioConfigField,
  StremioManifest,
  StremioMeta,
  StremioMetaResponse,
  StremioResource,
  StremioStream,
  StremioStreamResponse,
  StremioSubtitle,
  StremioSubtitlesResponse,
  StremioVideo,
} from './types.ts';

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max) : '';
}

/** Como `text`, mas mantém as quebras de linha (título de stream separa arquivo, seeds e idiomas por linha). */
function multiline(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f]/g, ' ').replace(/\n{2,}/g, '\n').trim().slice(0, max);
}

function stringList(value: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => text(item, maxLen)).filter(Boolean).slice(0, maxItems);
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function cacheHints(raw: Record<string, unknown>) {
  return {
    ...(optionalNumber(raw.cacheMaxAge) !== undefined ? { cacheMaxAge: optionalNumber(raw.cacheMaxAge) } : {}),
    ...(optionalNumber(raw.staleRevalidate) !== undefined ? { staleRevalidate: optionalNumber(raw.staleRevalidate) } : {}),
    ...(optionalNumber(raw.staleError) !== undefined ? { staleError: optionalNumber(raw.staleError) } : {}),
  };
}

export function looksLikeStremioManifest(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const record = raw as Record<string, unknown>;
  return Array.isArray(record.resources) || Array.isArray(record.catalogs) || typeof record.behaviorHints === 'object';
}

function parseResources(value: unknown): StremioResource[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 20) return null;
  const out: StremioResource[] = [];
  for (const entry of value) {
    if (typeof entry === 'string') {
      const name = text(entry, 40);
      if (!name) return null;
      out.push({ name });
      continue;
    }
    if (!entry || typeof entry !== 'object') return null;
    const record = entry as Record<string, unknown>;
    const name = text(record.name, 40);
    if (!name) return null;
    const types = stringList(record.types, 12, 40);
    const idPrefixes = stringList(record.idPrefixes, 20, 40);
    out.push({
      name,
      ...(types.length ? { types } : {}),
      ...(idPrefixes.length ? { idPrefixes } : {}),
    });
  }
  return out;
}

function parseCatalogs(value: unknown): StremioCatalogDef[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 100) return null;
  const out: StremioCatalogDef[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') return null;
    const record = entry as Record<string, unknown>;
    const type = text(record.type, 40);
    const id = text(record.id, 80);
    const name = text(record.name, 80);
    if (!type || !id || !name) return null;
    const extra: StremioCatalogDef['extra'] = [];
    if (Array.isArray(record.extra)) {
      for (const item of record.extra.slice(0, 12)) {
        if (!item || typeof item !== 'object') continue;
        const extraRecord = item as Record<string, unknown>;
        const extraName = text(extraRecord.name, 40);
        if (!extraName) continue;
        const options = stringList(extraRecord.options, 80, 60);
        extra.push({
          name: extraName,
          ...(extraRecord.isRequired === true ? { isRequired: true } : {}),
          ...(options.length ? { options } : {}),
          ...(typeof extraRecord.optionsLimit === 'number' ? { optionsLimit: extraRecord.optionsLimit } : {}),
        });
      }
    }
    out.push({ type, id, name, ...(extra.length ? { extra } : {}) });
  }
  return out;
}

function parseConfig(value: unknown): StremioConfigField[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 20) return null;
  const out: StremioConfigField[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') return null;
    const record = entry as Record<string, unknown>;
    const key = text(record.key, 40);
    if (!/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(key)) return null;
    const fallback = record.default;
    const options = stringList(record.options, 80, 60);
    out.push({
      key,
      type: text(record.type, 20) || 'text',
      ...(text(record.title, 80) ? { title: text(record.title, 80) } : {}),
      ...(typeof fallback === 'string' || typeof fallback === 'number' || typeof fallback === 'boolean'
        ? { default: String(fallback).slice(0, 200) }
        : {}),
      ...(record.required === true ? { required: true } : {}),
      ...(options.length ? { options } : {}),
    });
  }
  return out;
}

function parseHints(value: unknown): StremioBehaviorHints {
  if (!value || typeof value !== 'object') return {};
  const record = value as Record<string, unknown>;
  return {
    ...(record.configurable === true ? { configurable: true } : {}),
    ...(record.configurationRequired === true ? { configurationRequired: true } : {}),
    ...(record.adult === true ? { adult: true } : {}),
    ...(record.p2p === true ? { p2p: true } : {}),
  };
}

/** `null` quando o JSON não é um manifest Stremio utilizável. */
export function parseStremioManifest(raw: unknown): StremioManifest | null {
  if (!looksLikeStremioManifest(raw)) return null;
  const record = raw as Record<string, unknown>;
  const id = text(record.id, 80);
  const version = text(record.version, 20);
  const name = text(record.name, 80);
  const resources = parseResources(record.resources);
  const types = stringList(record.types, 12, 40);
  const catalogs = parseCatalogs(record.catalogs);
  const config = parseConfig(record.config);
  if (!id || !version || !name || !resources || !types.length || !catalogs || !config) return null;
  if (!resources.some((resource) => resource.name === 'catalog' || resource.name === 'meta' || resource.name === 'stream' || resource.name === 'subtitles')) {
    return null;
  }
  const logo = text(record.logo, 500);
  const idPrefixes = stringList(record.idPrefixes, 20, 40);
  return {
    id,
    version,
    name,
    description: text(record.description, 400),
    resources,
    types,
    catalogs,
    config,
    behaviorHints: parseHints(record.behaviorHints),
    ...(logo.startsWith('http://') || logo.startsWith('https://') ? { logo } : {}),
    ...(idPrefixes.length ? { idPrefixes } : {}),
  };
}

export function addonResource(manifest: StremioManifest, name: string): StremioResource | null {
  return manifest.resources.find((resource) => resource.name === name) ?? null;
}

export function idMatchesPrefixes(prefixes: string[] | undefined, id: string): boolean {
  if (!prefixes?.length) return true;
  return prefixes.some((prefix) => id.startsWith(prefix));
}

export function defaultAddonConfig(fields: StremioConfigField[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const field of fields) {
    if (field.default) out[field.key] = field.default;
  }
  return out;
}

/** Mantém só chaves declaradas no manifest e exige as marcadas como obrigatórias. */
export function configFromFields(fields: StremioConfigField[], values: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const field of fields) {
    const typed = (values[field.key] ?? field.default ?? '').trim().slice(0, 200);
    if (field.required && !typed) {
      throw new Error(`Preencha ${field.title || field.key}.`);
    }
    if (field.options?.length && typed && !field.options.includes(typed)) {
      throw new Error(`${field.title || field.key} não está entre as opções do addon.`);
    }
    if (typed) out[field.key] = typed;
  }
  return out;
}

function parseSubtitleList(value: unknown): StremioSubtitle[] {
  if (!Array.isArray(value)) return [];
  const out: StremioSubtitle[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    const url = text(item.url, 2048);
    if (!url) continue;
    out.push({ url, lang: text(item.lang, 16) || 'und' });
    if (out.length >= 200) break;
  }
  return out;
}

function parseStream(value: unknown): StremioStream | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const hints = record.behaviorHints;
  const hintRecord = hints && typeof hints === 'object' ? (hints as Record<string, unknown>) : null;
  const fileIdx = typeof record.fileIdx === 'number' && Number.isInteger(record.fileIdx) && record.fileIdx >= 0 && record.fileIdx <= 100_000
    ? record.fileIdx
    : undefined;
  const subtitles = parseSubtitleList(record.subtitles);
  return {
    ...(text(record.url, 2048) ? { url: text(record.url, 2048) } : {}),
    ...(text(record.ytId, 40) ? { ytId: text(record.ytId, 40) } : {}),
    ...(text(record.infoHash, 80) ? { infoHash: text(record.infoHash, 80) } : {}),
    ...(text(record.externalUrl, 2048) ? { externalUrl: text(record.externalUrl, 2048) } : {}),
    ...(multiline(record.name, 160) ? { name: multiline(record.name, 160) } : {}),
    ...(multiline(record.title, 800) ? { title: multiline(record.title, 800) } : {}),
    ...(multiline(record.description, 800) ? { description: multiline(record.description, 800) } : {}),
    ...(subtitles.length ? { subtitles } : {}),
    ...(fileIdx !== undefined ? { fileIdx } : {}),
    ...(hintRecord
      ? {
          behaviorHints: {
            ...(text(hintRecord.bingeGroup, 80) ? { bingeGroup: text(hintRecord.bingeGroup, 80) } : {}),
            ...(hintRecord.notWebReady === true ? { notWebReady: true } : {}),
            ...(text(hintRecord.videoHash, 128) ? { videoHash: text(hintRecord.videoHash, 128) } : {}),
            ...(typeof hintRecord.videoSize === 'number' && Number.isFinite(hintRecord.videoSize) && hintRecord.videoSize > 0 ? { videoSize: hintRecord.videoSize } : {}),
            ...(text(hintRecord.filename, 300) ? { filename: text(hintRecord.filename, 300) } : {}),
          },
        }
      : {}),
  };
}

function metricText(value: unknown, max: number): string {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value).slice(0, max);
  return text(value, max);
}

function wholeNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < 10000) return value;
  if (typeof value === 'string' && /^\d{1,4}$/.test(value)) return Number(value);
  return undefined;
}

function parseVideo(value: unknown): StremioVideo | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const id = text(record.id, 120);
  if (!id) return null;
  const streams = Array.isArray(record.streams)
    ? record.streams.map(parseStream).filter((stream): stream is StremioStream => stream !== null).slice(0, 20)
    : [];
  return {
    id,
    ...(text(record.title, 160) ? { title: text(record.title, 160) } : {}),
    ...(text(record.released, 40) ? { released: text(record.released, 40) } : {}),
    ...(text(record.thumbnail, 2000) || text(record.thumb, 2000) ? { thumbnail: text(record.thumbnail, 2000) || text(record.thumb, 2000) } : {}),
    ...(text(record.seasonPoster, 2000) ? { seasonPoster: text(record.seasonPoster, 2000) } : {}),
    ...(wholeNumber(record.season) !== undefined ? { season: wholeNumber(record.season) } : {}),
    ...(wholeNumber(record.episode) !== undefined ? { episode: wholeNumber(record.episode) } : {}),
    ...(metricText(record.imdbRating ?? record.rating, 8) ? { rating: metricText(record.imdbRating ?? record.rating, 8) } : {}),
    ...(metricText(record.runtime, 20) ? { runtime: metricText(record.runtime, 20) } : {}),
    ...(text(record.overview, 600) ? { overview: text(record.overview, 600) } : {}),
    ...(streams.length ? { streams } : {}),
  };
}

export function parseStremioMeta(value: unknown): StremioMeta | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const id = text(record.id, 120);
  const type = text(record.type, 40);
  const name = text(record.name, 160);
  if (!id || !type || !name) return null;
  const posterShape = record.posterShape;
  const hints = record.behaviorHints;
  const hintRecord = hints && typeof hints === 'object' ? (hints as Record<string, unknown>) : null;
  const videos = Array.isArray(record.videos)
    ? record.videos.map(parseVideo).filter((video): video is StremioVideo => video !== null).slice(0, 600)
    : [];
  const trailers = Array.isArray(record.trailers)
    ? record.trailers.slice(0, 12).flatMap((entry) => {
        if (!entry || typeof entry !== 'object') return [];
        const item = entry as Record<string, unknown>;
        const source = text(item.source, 80);
        if (!source) return [];
        return [{ source, type: text(item.type, 40) || 'Trailer' }];
      })
    : [];
  const links = Array.isArray(record.links)
    ? record.links.slice(0, 40).flatMap((entry) => {
        if (!entry || typeof entry !== 'object') return [];
        const item = entry as Record<string, unknown>;
        const linkName = text(item.name, 80);
        const url = text(item.url, 500);
        if (!linkName || !url) return [];
        return [{ name: linkName, category: text(item.category, 40), url }];
      })
    : [];
  return {
    id,
    type,
    name,
    ...(text(record.poster, 2000) ? { poster: text(record.poster, 2000) } : {}),
    ...(posterShape === 'poster' || posterShape === 'square' || posterShape === 'landscape' ? { posterShape } : {}),
    ...(text(record.background, 2000) ? { background: text(record.background, 2000) } : {}),
    ...(text(record.logo, 2000) ? { logo: text(record.logo, 2000) } : {}),
    ...(text(record.description, 600) ? { description: text(record.description, 600) } : {}),
    ...(text(record.releaseInfo, 40) ? { releaseInfo: text(record.releaseInfo, 40) } : {}),
    ...(text(record.released, 40) ? { released: text(record.released, 40) } : {}),
    ...(text(record.runtime, 20) ? { runtime: text(record.runtime, 20) } : {}),
    ...(stringList(record.genres, 8, 40).length ? { genres: stringList(record.genres, 8, 40) } : {}),
    ...(text(record.imdbRating, 8) ? { imdbRating: text(record.imdbRating, 8) } : {}),
    ...(stringList(record.director, 8, 80).length ? { director: stringList(record.director, 8, 80) } : {}),
    ...(stringList(record.cast, 20, 80).length ? { cast: stringList(record.cast, 20, 80) } : {}),
    ...(text(record.country, 8) ? { country: text(record.country, 8) } : {}),
    ...(text(record.language, 16) ? { language: text(record.language, 16) } : {}),
    ...(text(record.website, 300) ? { website: text(record.website, 300) } : {}),
    ...(text(record.status, 40) ? { status: text(record.status, 40) } : {}),
    ...(text(record.ageRating, 20) ? { ageRating: text(record.ageRating, 20) } : {}),
    ...(trailers.length ? { trailers } : {}),
    ...(links.length ? { links } : {}),
    ...(videos.length ? { videos } : {}),
    ...(hintRecord
      ? {
          behaviorHints: {
            ...(text(hintRecord.defaultVideoId, 120) ? { defaultVideoId: text(hintRecord.defaultVideoId, 120) } : {}),
            ...(hintRecord.hasScheduledVideos === true ? { hasScheduledVideos: true } : {}),
          },
        }
      : {}),
    ...(record.app_extras && typeof record.app_extras === 'object' ? { app_extras: record.app_extras as Record<string, unknown> } : {}),
  };
}

export function parseCatalogResponse(raw: unknown): StremioCatalogResponse {
  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as { metas?: unknown }).metas)) {
    throw new Error('A resposta do catálogo não tem a lista metas.');
  }
  const record = raw as Record<string, unknown>;
  const metas = (record.metas as unknown[]).slice(0, 100).map(parseStremioMeta).filter((meta): meta is StremioMeta => meta !== null);
  return { metas, ...cacheHints(record) };
}

export function parseMetaResponse(raw: unknown): StremioMetaResponse {
  const meta = raw && typeof raw === 'object' ? parseStremioMeta((raw as { meta?: unknown }).meta) : null;
  if (!meta) throw new Error('A resposta não tem o objeto meta.');
  return { meta, ...cacheHints(raw as Record<string, unknown>) };
}

export function parseSubtitlesResponse(raw: unknown): StremioSubtitlesResponse {
  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as { subtitles?: unknown }).subtitles)) {
    return { subtitles: [] };
  }
  return { subtitles: parseSubtitleList((raw as { subtitles: unknown }).subtitles) };
}

export function parseStreamResponse(raw: unknown): StremioStreamResponse {
  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as { streams?: unknown }).streams)) {
    throw new Error('A resposta não tem a lista streams.');
  }
  const record = raw as Record<string, unknown>;
  const streams = (record.streams as unknown[]).slice(0, 40).map(parseStream).filter((stream): stream is StremioStream => stream !== null);
  return { streams, ...cacheHints(record) };
}
