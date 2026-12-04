import type { PartyPlugin, PluginItem } from './plugins.ts';
import {
  attachPlaybackSubtitles,
  discoverPlaybackSources,
  type PlaybackSourceDiscovery,
} from './sourceDiscovery.ts';

const ready = new Map<string, PlaybackSourceDiscovery>();
const inflight = new Map<string, Promise<PlaybackSourceDiscovery>>();

interface PlaybackFlight {
  partial: PlaybackSourceDiscovery | null;
  error: string | null;
  dropped: boolean;
  listeners: Set<PlaybackSourceListener>;
}

export type PlaybackSourceListener = (update: { discovery: PlaybackSourceDiscovery } | { error: string }) => void;

const flights = new Map<string, PlaybackFlight>();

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
  const flight = flights.get(key);
  if (!flight) return;
  flight.dropped = true;
  flights.delete(key);
}

/**
 * A lista de torrents chega antes das legendas. Quem abre a tela no meio
 * recebe o que já existir e a atualização seguinte.
 */
export function watchPlaybackSources(
  plugin: PartyPlugin,
  item: PluginItem,
  listener: PlaybackSourceListener,
  discover: typeof discoverPlaybackSources = discoverPlaybackSources,
  attach: typeof attachPlaybackSubtitles = attachPlaybackSubtitles,
): () => void {
  const key = playbackSourceKey(plugin.id, item);
  const cached = ready.get(key);
  if (cached) {
    listener({ discovery: cached });
    return () => undefined;
  }
  let flight = flights.get(key);
  if (!flight) {
    flight = { partial: null, error: null, dropped: false, listeners: new Set() };
    flights.set(key, flight);
    const current = flight;
    void discover(plugin, item, undefined, undefined, { attachSubtitles: false })
      .then(async (partial) => {
        if (current.dropped) return;
        current.partial = partial;
        for (const subscriber of current.listeners) subscriber({ discovery: partial });
        const full = await attach(partial, item).catch(() => partial);
        if (current.dropped) return;
        ready.set(key, full);
        if (full === partial) return;
        current.partial = full;
        for (const subscriber of current.listeners) subscriber({ discovery: full });
      })
      .catch((reason: unknown) => {
        if (current.dropped) return;
        const message = reason instanceof Error ? reason.message : 'Não consegui procurar fontes para esse título.';
        current.error = message;
        for (const subscriber of current.listeners) subscriber({ error: message });
      })
      .finally(() => {
        if (flights.get(key) === current) flights.delete(key);
      });
  }
  flight.listeners.add(listener);
  if (flight.partial) listener({ discovery: flight.partial });
  else if (flight.error) listener({ error: flight.error });
  return () => {
    flight?.listeners.delete(listener);
  };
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
  for (const flight of flights.values()) flight.dropped = true;
  flights.clear();
}
