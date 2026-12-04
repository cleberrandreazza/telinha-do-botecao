import type { PartyPlugin, PluginItem, PluginSource } from './plugins.ts';
import {
  loadInstalledPlugins,
  toPlugin,
  type FetchLike,
  type InstalledPlugin,
} from './plugins.ts';

export interface DiscoveredPlaybackSource {
  source: PluginSource;
  providers: string[];
}

export interface PlaybackSourceDiscovery {
  sources: DiscoveredPlaybackSource[];
  errors: Array<{ provider: string; message: string }>;
}

/**
 * Procura fontes no addon que originou o item e nos demais addons Stremio
 * instalados que declaram recursos meta ou stream.
 *
 * O item mantém o type/id Stremio do catálogo de origem; cada addon valida
 * esses identificadores de acordo com seus próprios idPrefixes.
 */
export async function discoverPlaybackSources(
  primaryPlugin: PartyPlugin,
  item: PluginItem,
  installed: InstalledPlugin[] = loadInstalledPlugins(),
  fetchFn?: FetchLike,
): Promise<PlaybackSourceDiscovery> {
  const candidates: Array<{ plugin: PartyPlugin; item: PluginItem }> = [
    { plugin: primaryPlugin, item },
  ];

  if (item.stremio) {
    for (const entry of installed) {
      if (entry.kind !== 'stremio') continue;
      if (entry.manifest.id === primaryPlugin.id) continue;
      const canResolve = entry.manifest.resources.some(
        (resource) => resource.name === 'meta' || resource.name === 'stream',
      );
      if (!canResolve) continue;
      candidates.push({ plugin: toPlugin(entry), item });
    }
  }

  const settled = await Promise.all(
    candidates.map(async ({ plugin, item: candidateItem }) => {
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
    }),
  );

  const sources = new Map<string, DiscoveredPlaybackSource>();
  const errors: PlaybackSourceDiscovery['errors'] = [];

  for (const result of settled) {
    if (result.error) errors.push({ provider: result.provider, message: result.error });
    for (const source of result.sources) {
      // O player atual ainda não baixa torrent quando o addon fornece apenas
      // infoHash, sem URL HTTP(S) nem ID de vídeo do YouTube.
      if (!source.url && source.infoHash && !source.ytId) {
        errors.push({
          provider: result.provider,
          message: 'A fonte retornou apenas infoHash; reprodução torrent ainda não está disponível nesta versão.',
        });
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

  return { sources: [...sources.values()].slice(0, 60), errors };
}
