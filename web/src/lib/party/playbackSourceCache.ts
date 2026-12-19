import type { PartyPlugin, PluginItem, PluginSource } from './plugins.ts';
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
/** Resolve quando as legendas da busca terminam (ou `null` se a busca falhou ou foi descartada). */
const subtitlesSettled = new Map<string, Promise<PlaybackSourceDiscovery | null>>();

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
    let settle: (value: PlaybackSourceDiscovery | null) => void = () => undefined;
    const settled = new Promise<PlaybackSourceDiscovery | null>((resolve) => { settle = resolve; });
    subtitlesSettled.set(key, settled);
    void discover(plugin, item, undefined, undefined, { attachSubtitles: false })
      .then(async (partial) => {
        if (current.dropped) return;
        current.partial = partial;
        for (const subscriber of current.listeners) subscriber({ discovery: partial });
        const full = await attach(partial, item).catch(() => partial);
        if (current.dropped) return;
        ready.set(key, full);
        settle(full);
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
        settle(null);
        if (subtitlesSettled.get(key) === settled) subtitlesSettled.delete(key);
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

function sameSource(a: PluginSource, b: PluginSource): boolean {
  if (a.infoHash || b.infoHash) {
    return (a.infoHash ?? '').toLowerCase() === (b.infoHash ?? '').toLowerCase() && (a.fileIdx ?? 0) === (b.fileIdx ?? 0);
  }
  return Boolean(a.url) && a.url === b.url;
}

/**
 * A lista de fontes aparece antes das legendas. Quem escolhe a fonte nesse
 * intervalo espera as legendas (até `timeoutMs`) para não abrir o filme sem elas.
 */
export async function playbackSourceWithSubtitles(
  key: string,
  source: PluginSource,
  timeoutMs = 8000,
): Promise<PluginSource> {
  let full = ready.get(key) ?? null;
  if (!full) {
    const pending = subtitlesSettled.get(key);
    if (!pending) return source;
    let timer: ReturnType<typeof setTimeout> | undefined;
    full = await Promise.race([
      pending,
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); }),
    ]);
    clearTimeout(timer);
  }
  const match = full?.sources.find((entry) => sameSource(entry.source, source))?.source;
  if (!match?.subtitles?.length) return source;
  return { ...source, subtitles: match.subtitles };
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
  subtitlesSettled.clear();
}
