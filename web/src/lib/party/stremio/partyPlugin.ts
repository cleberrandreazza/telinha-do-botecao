import type { FetchLike, PartyCatalog, PartyCatalogQuery, PartyPlugin, PluginItem, PluginSource } from '../plugins.ts';
import { presentSubtitles } from '../subtitleLabels.ts';
import { fetchAddonCatalog, fetchAddonMeta, fetchAddonStreams, fetchAddonSubtitles, stremioTransportBase } from './client.ts';
import type { StremioInstalled, StremioMeta, StremioStream, StremioSubtitle } from './types.ts';
import { addonResource, idMatchesPrefixes } from './validate.ts';
import { isHlsUrl } from '../playbackSource.ts';
import { isEpisodeId, shapeFromMeta } from '../titleShape.ts';

function yearOf(releaseInfo?: string): number | undefined {
  const match = /^(\d{4})/.exec(releaseInfo ?? '');
  if (!match) return undefined;
  const year = Number(match[1]);
  return year > 1800 ? year : undefined;
}

function minutesOf(runtime?: string): number | undefined {
  const match = /^(\d+)/.exec(runtime ?? '');
  return match ? Number(match[1]) : undefined;
}

export function metaToPluginItem(meta: StremioMeta): PluginItem {
  const year = yearOf(meta.releaseInfo);
  const runtime = minutesOf(meta.runtime);
  return {
    id: `${meta.type}:${meta.id}`,
    title: meta.name,
    ...(meta.poster ? { poster: meta.poster } : {}),
    ...(meta.background ? { background: meta.background } : {}),
    ...(meta.logo ? { logo: meta.logo } : {}),
    ...(meta.description ? { description: meta.description } : {}),
    ...(meta.genres?.length ? { genres: meta.genres } : {}),
    ...(year ? { year } : {}),
    ...(runtime ? { runtime } : {}),
    stremio: { type: meta.type, id: meta.id },
  };
}

function httpUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null;
  } catch {
    return null;
  }
}

function vttSubtitles(list: StremioSubtitle[] | undefined, origin?: string): NonNullable<PluginSource['subtitles']> {
  const out: NonNullable<PluginSource['subtitles']> = [];
  const from = origin?.trim().slice(0, 40);
  for (const item of list ?? []) {
    const url = httpUrl(item.url);
    if (!url) continue;
    const lang = item.lang || 'und';
    out.push({ url, lang, label: lang, ...(from ? { origin: from } : {}) });
    if (out.length >= 200) break;
  }
  return presentSubtitles(out);
}

function magnetHash(value: string | undefined): string {
  const match = /urn:btih:([a-f0-9]{40})/i.exec(value ?? '');
  return match?.[1]?.toLowerCase() ?? '';
}

function playableSource(stream: StremioStream, subtitleVideoId?: string): PluginSource | null {
  const rawUrl = stream.url ? httpUrl(stream.url) : null;
  const hls = Boolean(rawUrl && isHlsUrl(rawUrl));
  const webm = Boolean(rawUrl && new URL(rawUrl).pathname.toLowerCase().endsWith('.webm'));
  const declared = stream.infoHash && /^[0-9a-f]{40}$/i.test(stream.infoHash) ? stream.infoHash.toLowerCase() : '';
  const infoHash = declared || magnetHash(stream.url);
  const ytId = typeof stream.ytId === 'string' && /^[A-Za-z0-9_-]{11}$/.test(stream.ytId.trim()) ? stream.ytId.trim() : '';
  // O campo `url` do Stremio é um stream. Muitos addons entregam MP4/HLS sem extensão no caminho.
  if (!rawUrl && !infoHash && !ytId) return null;
  const type = hls ? 'hls' : webm ? 'webm' : 'mp4';
  const fileIdx = typeof stream.fileIdx === 'number' && Number.isInteger(stream.fileIdx) && stream.fileIdx >= 0 ? stream.fileIdx : 0;
  const subtitles = vttSubtitles(stream.subtitles);
  const hints = stream.behaviorHints;
  return {
    label: stream.title || stream.description || stream.name || (ytId ? 'YouTube' : infoHash ? 'Torrent' : type.toUpperCase()),
    ...(stream.name ? { name: stream.name } : {}),
    url: rawUrl ?? '',
    type,
    ...(infoHash ? { infoHash, fileIdx } : {}),
    ...(ytId ? { ytId } : {}),
    ...(subtitleVideoId ? { subtitleVideoId } : {}),
    ...(hints?.videoHash ? { videoHash: hints.videoHash } : {}),
    ...(hints?.videoSize ? { videoSize: hints.videoSize } : {}),
    ...(hints?.filename || stream.title || stream.description || stream.name ? { filename: hints?.filename || stream.title || stream.description || stream.name } : {}),
    ...(subtitles.length ? { subtitles } : {}),
  };
}

function assertResourceId(installed: StremioInstalled, resourceName: 'meta' | 'stream' | 'subtitles', type: string, id: string) {
  const resource = addonResource(installed.manifest, resourceName);
  if (!resource) return;
  if (resource.types?.length && !resource.types.includes(type)) {
    throw new Error(`Esse addon não oferece o recurso ${resourceName} para esse tipo de título.`);
  }
  if (!idMatchesPrefixes(resource.idPrefixes, id)) {
    throw new Error('O id desse título não é aceito por esse addon.');
  }
}

/**
 * Resolve IDs alternativos conhecidos pelo addon de catálogo (por exemplo,
 * TMDB -> IMDb) para consultar addons de stream que aceitam apenas tt IDs.
 */
export async function resolveStremioLookupIds(
  installed: StremioInstalled,
  type: string,
  id: string,
  fetchFn: FetchLike = fetch,
): Promise<string[]> {
  if (isEpisodeId(id)) return [id];
  const ids = new Set<string>([id]);
  const resource = addonResource(installed.manifest, 'meta');
  if (!resource) return [...ids];

  try {
    assertResourceId(installed, 'meta', type, id);
    const meta = (await fetchAddonMeta(
      stremioTransportBase(installed.manifest, installed.url, installed.config),
      type,
      id,
      fetchFn,
    )).meta;

    if (/^tt\d{5,}$/i.test(meta.id)) ids.add(meta.id);
    // Em séries, addons de catálogo podem indicar o episódio selecionado/default.
    // O recurso subtitles precisa do videoId (ex.: tt...:1:2), não só do ID da série.
    const defaultVideoId = meta.behaviorHints?.defaultVideoId;
    if (defaultVideoId && defaultVideoId.length <= 120) ids.add(defaultVideoId);
    for (const link of meta.links ?? []) {
      const category = `${link.category} ${link.name}`.toLowerCase();
      if (!category.includes('imdb')) continue;
      const match = /tt\d{5,}/i.exec(`${link.url} ${link.name}`);
      if (match) ids.add(match[0]);
    }
  } catch {
    // A falha ao enriquecer IDs não deve impedir a consulta pelo ID original.
  }

  return [...ids];
}

/** Consulta legendas de um addon Stremio, inclusive quando ele não fornece catálogo ou streams. */
export async function fetchStremioSubtitles(
  installed: StremioInstalled,
  type: string,
  id: string,
  fetchFn: FetchLike = fetch,
  extra?: { videoHash?: string; videoSize?: number; filename?: string },
): Promise<NonNullable<PluginSource['subtitles']>> {
  if (!addonResource(installed.manifest, 'subtitles')) return [];
  assertResourceId(installed, 'subtitles', type, id);
  const body = await fetchAddonSubtitles(
    stremioTransportBase(installed.manifest, installed.url, installed.config),
    type,
    id,
    fetchFn,
    extra,
  );
  return vttSubtitles(body.subtitles, installed.manifest.name);
}

export function createStremioPartyPlugin(installed: StremioInstalled): PartyPlugin {
  const base = () => stremioTransportBase(installed.manifest, installed.url, installed.config);
  const catalogs: PartyCatalog[] = installed.manifest.catalogs.map((catalog) => {
    const supportsSearch = catalog.extra?.some((extra) => extra.name === 'search') ?? false;
    const supportsSkip = catalog.extra?.some((extra) => extra.name === 'skip') ?? false;
    const genres = catalog.extra?.find((extra) => extra.name === 'genre')?.options ?? [];
    return {
      key: `${catalog.type}/${catalog.id}`,
      name: catalog.name,
      supportsSearch,
      supportsSkip,
      genres,
      async load(input: PartyCatalogQuery = {}, fetchFn: FetchLike = fetch) {
        const extra: Record<string, string | number | undefined> = {};
        const query = input.query?.trim();
        if (query && supportsSearch) extra.search = query;
        if (input.genre && genres.includes(input.genre)) extra.genre = input.genre;
        if (input.skip && input.skip > 0 && supportsSkip) extra.skip = input.skip;
        const body = await fetchAddonCatalog(base(), catalog.type, catalog.id, extra, fetchFn);
        return body.metas.map(metaToPluginItem);
      },
    };
  });

  return {
    id: installed.manifest.id,
    name: installed.manifest.name,
    description: installed.manifest.description,
    catalogs,
    async search(query, fetchFn = fetch) {
      const picked = catalogs.filter((catalog) => (query.trim() ? catalog.supportsSearch : true)).slice(0, query.trim() ? 4 : 1);
      const chunks = await Promise.all(picked.map((catalog) => catalog.load({ query }, fetchFn)));
      return chunks.flat().slice(0, 40);
    },
    async title(item, fetchFn = fetch) {
      const ref = item.stremio;
      if (!ref || !addonResource(installed.manifest, 'meta')) return null;
      assertResourceId(installed, 'meta', ref.type, ref.id);
      const meta = (await fetchAddonMeta(base(), ref.type, ref.id, fetchFn)).meta;
      return shapeFromMeta(meta);
    },
    async sources(item, fetchFn = fetch) {
      const ref = item.stremio;
      if (!ref) return item.sources ?? [];
      const episodeRequest = isEpisodeId(ref.id);
      const metaResource = addonResource(installed.manifest, 'meta');
      let meta: StremioMeta | null = null;
      if (metaResource) {
        try {
          assertResourceId(installed, 'meta', ref.type, ref.id);
          meta = (await fetchAddonMeta(base(), ref.type, ref.id, fetchFn)).meta;
        } catch (error) {
          if (!episodeRequest) throw error;
        }
      }
      const videoId = episodeRequest ? ref.id : (meta?.behaviorHints?.defaultVideoId || ref.id);
      const videos = meta?.videos ?? [];
      const chosen = videos.filter((video) => video.id === videoId);
      const pool = chosen.length ? chosen : (episodeRequest ? [] : videos);
      const embedded = pool.flatMap((video) => (video.streams ?? []).map((stream) => playableSource(stream, video.id))).filter((source): source is PluginSource => source !== null);
      if (embedded.length) return withAddonSubtitles(ref.type, videoId, embedded, fetchFn);
      if (!addonResource(installed.manifest, 'stream')) {
        throw new Error('Esse addon só traz catálogo e ficha. Para assistir, use um arquivo, um link ou um addon com stream.');
      }
      assertResourceId(installed, 'stream', ref.type, videoId);
      const streams = await fetchAddonStreams(base(), ref.type, videoId, fetchFn);
      const playable = streams.streams.map((stream) => playableSource(stream, videoId)).filter((source): source is PluginSource => source !== null);
      if (!playable.length) throw new Error('Nenhuma fonte em MP4, WebM, HLS ou infoHash nesse addon.');
      return withAddonSubtitles(ref.type, videoId, playable, fetchFn);
    },
  };

  async function withAddonSubtitles(type: string, id: string, sources: PluginSource[], fetchFn: FetchLike): Promise<PluginSource[]> {
    if (!addonResource(installed.manifest, 'subtitles')) return sources;
    return Promise.all(sources.map(async (source) => {
      try {
        const body = await fetchAddonSubtitles(base(), type, source.subtitleVideoId || id, fetchFn, {
          videoHash: source.videoHash,
          videoSize: source.videoSize,
          filename: source.filename || source.label,
        });
        const extra = vttSubtitles(body.subtitles);
        if (!extra.length) return source;
        return { ...source, subtitles: presentSubtitles([...(source.subtitles ?? []), ...extra]) };
      } catch {
        return source;
      }
    }));
  };
}
