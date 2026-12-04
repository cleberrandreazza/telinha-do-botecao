import type { PartyPlugin, PluginItem, PluginSource } from './plugins.ts';
import {
  loadInstalledPlugins,
  toPlugin,
  type FetchLike,
  type InstalledPlugin,
} from './plugins.ts';
import { resolveStremioLookupIds } from './stremio/partyPlugin.ts';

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
): Promise<PlaybackSourceDiscovery> {
  const candidates: Array<{ plugin: PartyPlugin; item: PluginItem; lookupIds?: string[] }> = [
    { plugin: primaryPlugin, item },
  ];

  if (item.stremio) {
    const catalogAddon = installed.find(
      (entry): entry is Extract<InstalledPlugin, { kind: 'stremio' }> =>
        entry.kind === 'stremio' && entry.manifest.id === primaryPlugin.id,
    );
    let lookupIds = [item.stremio.id];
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
      // O player atual ainda não baixa torrent quando o addon fornece apenas
      // infoHash, sem URL HTTP(S) nem ID de vídeo do YouTube.
      if (!source.url && source.infoHash && !source.ytId) {
        addError(result.provider, 'A fonte retornou apenas infoHash; reprodução torrent ainda não está disponível nesta versão.');
        continue;
      }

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

  return { sources: [...sources.values()].slice(0, 60), errors: [...errorCounts.values()] };
}
