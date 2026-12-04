import type { PartyPlugin, PluginItem } from './plugins.ts';
import { discoverPlaybackSources, type PlaybackSourceDiscovery } from './sourceDiscovery.ts';

const ready = new Map<string, PlaybackSourceDiscovery>();
const inflight = new Map<string, Promise<PlaybackSourceDiscovery>>();

export function playbackSourceKey(pluginId: string, item: PluginItem): string {
  const type = item.stremio?.type ?? 'item';
  const id = item.stremio?.id ?? item.id;
  return `${pluginId}:${type}:${id}`;
}

export function peekPlaybackSources(key: string): PlaybackSourceDiscovery | null {
  return ready.get(key) ?? null;
}

export function dropPlaybackSources(key: string): void {
  ready.delete(key);
}

/** Uma busca por título. A segunda leitura reaproveita o resultado ou a busca em andamento. */
export function loadPlaybackSources(
  plugin: PartyPlugin,
  item: PluginItem,
  discover: typeof discoverPlaybackSources = discoverPlaybackSources,
): Promise<PlaybackSourceDiscovery> {
  const key = playbackSourceKey(plugin.id, item);
  const hit = ready.get(key);
  if (hit) return Promise.resolve(hit);
  const pending = inflight.get(key);
  if (pending) return pending;
  const request = discover(plugin, item).then((result) => {
    ready.set(key, result);
    inflight.delete(key);
    return result;
  }, (reason: unknown) => {
    inflight.delete(key);
    throw reason;
  });
  inflight.set(key, request);
  return request;
}

export function resetPlaybackSourceCache(): void {
  ready.clear();
  inflight.clear();
}
