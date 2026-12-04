import type { FetchLike } from '../plugins.ts';
import type { StremioCatalogResponse, StremioManifest, StremioMetaResponse, StremioStreamResponse, StremioSubtitlesResponse } from './types.ts';
import { addonTransportBase, catalogRequestUrl, metaRequestUrl, streamRequestUrl, subtitlesRequestUrl } from './transport.ts';
import { parseCatalogResponse, parseMetaResponse, parseStreamResponse, parseSubtitlesResponse } from './validate.ts';

async function readJson(url: string, fetchFn: FetchLike): Promise<unknown> {
  const response = await fetchFn(url);
  if (!response.ok) throw new Error('O addon não respondeu.');
  return response.json();
}

export async function fetchAddonCatalog(
  base: string,
  type: string,
  id: string,
  extra: Record<string, string | number | undefined> | undefined,
  fetchFn: FetchLike,
): Promise<StremioCatalogResponse> {
  return parseCatalogResponse(await readJson(catalogRequestUrl(base, type, id, extra), fetchFn));
}

export async function fetchAddonMeta(base: string, type: string, id: string, fetchFn: FetchLike): Promise<StremioMetaResponse> {
  return parseMetaResponse(await readJson(metaRequestUrl(base, type, id), fetchFn));
}

export async function fetchAddonStreams(base: string, type: string, id: string, fetchFn: FetchLike): Promise<StremioStreamResponse> {
  return parseStreamResponse(await readJson(streamRequestUrl(base, type, id), fetchFn));
}

export async function fetchAddonSubtitles(
  base: string,
  type: string,
  id: string,
  fetchFn: FetchLike,
  extra?: Record<string, string | number | undefined>,
): Promise<StremioSubtitlesResponse> {
  return parseSubtitlesResponse(await readJson(subtitlesRequestUrl(base, type, id, extra), fetchFn));
}

export function stremioTransportBase(manifest: StremioManifest, manifestUrl: string, config: Record<string, string>): string {
  const root = manifestUrl.replace(/\/manifest\.json$/i, '');
  return addonTransportBase(root, config, manifest.behaviorHints.configurable === true);
}
