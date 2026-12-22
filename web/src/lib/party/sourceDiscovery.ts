import type { PartyPlugin, PluginItem, PluginSource } from './plugins.ts';
import {
  loadInstalledPlugins,
  toPlugin,
  type FetchLike,
  type InstalledPlugin,
} from './plugins.ts';
import { presentSubtitles } from './subtitleLabels.ts';
import { fetchStremioSubtitles, resolveStremioLookupIds } from './stremio/partyPlugin.ts';

export interface DiscoveredPlaybackSource {
  source: PluginSource;
  providers: string[];
}

export interface PlaybackSourceDiscovery {
  sources: DiscoveredPlaybackSource[];
  errors: Array<{ provider: string; message: string; count: number }>;
}

/**
 * Procura fontes no addon que originou o item e nos demais addons Stremio
 * instalados que declaram recursos meta ou stream.
 *
 * Quando o catálogo fornece um ID TMDB, tenta também o IMDb ID exposto pelos
 * metadados para addons de stream que aceitam apenas IDs tt.
 */
export async function discoverPlaybackSources(
  primaryPlugin: PartyPlugin,
  item: PluginItem,
  installed: InstalledPlugin[] = loadInstalledPlugins(),
  fetchFn?: FetchLike,
  options?: { attachSubtitles?: boolean },
): Promise<PlaybackSourceDiscovery> {
  const candidates: Array<{ plugin: PartyPlugin; item: PluginItem; lookupIds?: string[] }> = [
    { plugin: primaryPlugin, item },
  ];
  let lookupIds = item.stremio ? [item.stremio.id] : [];
  const subtitleAddons = item.stremio
    ? installed.filter((entry): entry is Extract<InstalledPlugin, { kind: 'stremio' }> =>
        entry.kind === 'stremio' && entry.manifest.resources.some((resource) => resource.name === 'subtitles'),
      )
    : [];

  if (item.stremio) {
    const catalogAddon = installed.find(
      (entry): entry is Extract<InstalledPlugin, { kind: 'stremio' }> =>
        entry.kind === 'stremio' && entry.manifest.id === primaryPlugin.id,
    );
    if (catalogAddon) {
      lookupIds = await resolveStremioLookupIds(catalogAddon, item.stremio.type, item.stremio.id, fetchFn);
    }

    for (const entry of installed) {
      if (entry.kind !== 'stremio') continue;
      if (entry.manifest.id === primaryPlugin.id) continue;
      const canResolve = entry.manifest.resources.some(
        (resource) => resource.name === 'meta' || resource.name === 'stream',
      );
      if (!canResolve) continue;
      candidates.push({ plugin: toPlugin(entry), item, lookupIds });
    }
  }

  const settled = await Promise.all(
    candidates.map(async ({ plugin, item: candidateItem, lookupIds }) => {
      if (!lookupIds?.length || !candidateItem.stremio) {
        try {
          const sources = await plugin.sources(candidateItem, fetchFn);
          return { provider: plugin.name, sources, error: null as string | null };
        } catch (reason) {
          return {
            provider: plugin.name,
            sources: [] as PluginSource[],
            error: reason instanceof Error ? reason.message : 'Falha ao consultar este addon.',
          };
        }
      }

      let lastError: string | null = null;
      for (const id of lookupIds) {
        try {
          const sources = await plugin.sources({
            ...candidateItem,
            stremio: { ...candidateItem.stremio, id },
          }, fetchFn);
          if (sources.length) return { provider: plugin.name, sources, error: null as string | null };
        } catch (reason) {
          lastError = reason instanceof Error ? reason.message : 'Falha ao consultar este addon.';
        }
      }
      return {
        provider: plugin.name,
        sources: [] as PluginSource[],
        error: lastError,
      };
    }),
  );

  const sources = new Map<string, DiscoveredPlaybackSource>();
  const errorCounts = new Map<string, { provider: string; message: string; count: number }>();
  const addError = (provider: string, message: string) => {
    const key = `${provider.toLocaleLowerCase()}|${message}`;
    const existing = errorCounts.get(key);
    if (existing) existing.count += 1;
    else errorCounts.set(key, { provider, message, count: 1 });
  };

  for (const result of settled) {
    if (result.error) addError(result.provider, result.error);
    for (const source of result.sources) {
      // infoHash sem URL é uma fonte válida no app desktop: o motor BitTorrent
      // resolve os metadados e entrega o arquivo pelo gateway HTTP local.
      const identity = source.ytId
        ? `youtube:${source.ytId}`
        : source.url
          ? `url:${source.url}`
          : `hash:${source.infoHash ?? ''}:${source.fileIdx ?? 0}`;
      const key = `${identity}|${source.type}`;
      const existing = sources.get(key);
      if (existing) {
        if (!existing.providers.includes(result.provider)) existing.providers.push(result.provider);
      } else {
        sources.set(key, { source, providers: [result.provider] });
      }
    }
  }

  const discovery: PlaybackSourceDiscovery = {
    sources: [...sources.values()].slice(0, 60),
    errors: [...errorCounts.values()],
  };
  if (options?.attachSubtitles === false || !item.stremio || discovery.sources.length === 0 || subtitleAddons.length === 0) {
    return discovery;
  }
  return attachPlaybackSubtitles(discovery, item, installed, fetchFn, lookupIds);
}

/** Completa as fontes já listadas com legendas. A lista pode aparecer antes desta etapa. */
export async function attachPlaybackSubtitles(
  discovery: PlaybackSourceDiscovery,
  item: PluginItem,
  installed: InstalledPlugin[] = loadInstalledPlugins(),
  fetchFn?: FetchLike,
  lookupIds: string[] = item.stremio ? [item.stremio.id] : [],
): Promise<PlaybackSourceDiscovery> {
  if (!item.stremio || discovery.sources.length === 0) return discovery;
  const subtitleAddons = installed.filter((entry): entry is Extract<InstalledPlugin, { kind: 'stremio' }> =>
    entry.kind === 'stremio' && entry.manifest.resources.some((resource) => resource.name === 'subtitles'),
  );
  if (subtitleAddons.length === 0) return discovery;
  const sources = discovery.sources.slice(0, 12).map((entry) => ({
    ...entry,
    providers: [...entry.providers],
    source: { ...entry.source },
  }));
  const errors = discovery.errors.map((entry) => ({ ...entry }));
  const addError = (provider: string, message: string) => {
    const key = `${provider.toLocaleLowerCase()}|${message}`;
    const existing = errors.find((entry) => `${entry.provider.toLocaleLowerCase()}|${entry.message}` === key);
    if (existing) existing.count += 1;
    else errors.push({ provider, message, count: 1 });
  };
  await Promise.all(subtitleAddons.flatMap((addon) => sources.map(async (discovered) => {
    const source = discovered.source;
    const ids = [...new Set([source.subtitleVideoId, ...lookupIds].filter((id): id is string => Boolean(id)))]
      .sort((a, b) => subtitleQueryRank(a) - subtitleQueryRank(b));
    let subtitles: NonNullable<PluginSource['subtitles']> = [];
    let lastError: string | null = null;
    for (const id of ids) {
      try {
        subtitles = await fetchStremioSubtitles(addon, item.stremio!.type, id, fetchFn, {
          videoHash: source.videoHash,
          videoSize: source.videoSize,
          filename: source.filename || source.label,
        });
        if (subtitles.length) break;
      } catch (reason) {
        lastError = reason instanceof Error ? reason.message : 'Falha ao consultar legendas deste addon.';
      }
    }
    if (lastError && subtitles.length === 0) addError(addon.manifest.name, lastError);
    if (!subtitles.length) return;
    const merged = [...(source.subtitles ?? [])];
    for (const subtitle of subtitles) {
      if (!merged.some((entry) => entry.url === subtitle.url)) merged.push(subtitle);
    }
    discovered.source = { ...source, subtitles: presentSubtitles(merged) };
    if (!discovered.providers.includes(addon.manifest.name)) discovered.providers.push(addon.manifest.name);
  })));
  // Da 13ª fonte em diante não há consulta por arquivo: recebem a lista geral do
  // título, uma consulta por addon e por vídeo. Sem isso, essas fontes abriam sem legenda.
  const rest = discovery.sources.slice(12).map((entry) => ({
    ...entry,
    providers: [...entry.providers],
    source: { ...entry.source },
  }));
  const generic = new Map<string, Promise<NonNullable<PluginSource['subtitles']>>>();
  const genericFor = (addon: (typeof subtitleAddons)[number], videoId: string | undefined) => {
    const key = `${addon.url}|${videoId ?? ''}`;
    let pending = generic.get(key);
    if (!pending) {
      const ids = [...new Set([videoId, ...lookupIds].filter((id): id is string => Boolean(id)))]
        .sort((a, b) => subtitleQueryRank(a) - subtitleQueryRank(b));
      pending = (async () => {
        for (const id of ids) {
          try {
            const found = await fetchStremioSubtitles(addon, item.stremio!.type, id, fetchFn);
            if (found.length) return found;
          } catch {
            // Erro já aparece (se houver) pela consulta das primeiras fontes.
          }
        }
        return [];
      })();
      generic.set(key, pending);
    }
    return pending;
  };
  await Promise.all(subtitleAddons.flatMap((addon) => rest.map(async (discovered) => {
    const source = discovered.source;
    const subtitles = await genericFor(addon, source.subtitleVideoId);
    if (!subtitles.length) return;
    const merged = [...(discovered.source.subtitles ?? [])];
    for (const subtitle of subtitles) {
      if (!merged.some((entry) => entry.url === subtitle.url)) merged.push(subtitle);
    }
    discovered.source = { ...discovered.source, subtitles: presentSubtitles(merged) };
    if (!discovered.providers.includes(addon.manifest.name)) discovered.providers.push(addon.manifest.name);
  })));
  return {
    sources: [...sources, ...rest],
    errors,
  };
}

/** Episódio (`tt…:1:2`) antes do id da série. A série devolve outra lista. */
function subtitleQueryRank(id: string): number {
  if (/^tt\d+:\d+:\d+/.test(id)) return 0;
  if (/^tt\d+$/.test(id)) return 1;
  return 2;
}

/**
 * Legendas pelo hash do arquivo que está tocando (como o Nuvio). Sem o hash o
 * OpenSubtitles pode não achar nada para o IMDb; com ele, acha as legendas
 * enviadas para aquele arquivo. Addon que falha fica de fora, sem erro.
 */
export async function fetchHashedSubtitles(
  title: { type: string; id: string; lookupIds?: string[] },
  hash: { videoHash: string; videoSize: number },
  installed: InstalledPlugin[] = loadInstalledPlugins(),
  fetchFn?: FetchLike,
  filename?: string,
): Promise<NonNullable<PluginSource['subtitles']>> {
  const subtitleAddons = installed.filter((entry): entry is Extract<InstalledPlugin, { kind: 'stremio' }> =>
    entry.kind === 'stremio' && entry.manifest.resources.some((resource) => resource.name === 'subtitles'),
  );
  const ids = [...new Set([title.id, ...(title.lookupIds ?? [])].filter(Boolean))]
    .sort((a, b) => subtitleQueryRank(a) - subtitleQueryRank(b));
  const found = await Promise.all(subtitleAddons.map(async (addon) => {
    for (const id of ids) {
      try {
        const list = await fetchStremioSubtitles(addon, title.type, id, fetchFn, {
          videoHash: hash.videoHash,
          videoSize: hash.videoSize,
          ...(filename ? { filename } : {}),
        });
        if (list.length) return list;
      } catch {
        // Id não aceito ou addon fora do ar: tenta o próximo id.
      }
    }
    return [];
  }));
  const merged: NonNullable<PluginSource['subtitles']> = [];
  for (const subtitle of found.flat()) {
    if (!merged.some((entry) => entry.url === subtitle.url)) merged.push({ ...subtitle, matched: true });
  }
  return presentSubtitles(merged);
}
