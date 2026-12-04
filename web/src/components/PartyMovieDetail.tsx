import { useEffect, useMemo, useState } from 'react';
import {
  dropPlaybackSources,
  loadPlaybackSources,
  peekPlaybackSources,
  playbackSourceKey,
} from '../lib/party/playbackSourceCache';
import type { PartyPlugin, PluginItem, PluginSource } from '../lib/party/plugins';
import { type DiscoveredPlaybackSource, type PlaybackSourceDiscovery } from '../lib/party/sourceDiscovery';
import { episodeCode, episodeHeading, isSeriesType, seasonNumbers, type SeriesEpisode, type TitleShape } from '../lib/party/titleShape';
import SeriesEpisodes from './SeriesEpisodes';
import PartySourceList from './PartySourceList';
import Icon from './ui/Icon';

interface PartyMovieDetailProps {
  plugin: PartyPlugin;
  item: PluginItem;
  onBack: () => void;
  onWatch: (source: PluginSource, title: string) => void;
  queueMode?: boolean;
  onQueue?: (source: PluginSource, title: string, position: 'next' | 'end') => void;
}

/** Filme devolve o próprio item. Série só toca o episódio escolhido. */
function playbackTarget(item: PluginItem, kind: TitleShape['kind'], episode: SeriesEpisode | null): PluginItem | null {
  if (kind !== 'series') return item;
  if (!episode || !item.stremio) return null;
  return {
    ...item,
    title: `${item.title} — ${episodeCode(episode)}`,
    stremio: { ...item.stremio, id: episode.id },
  };
}

/** Detalhe do título. A lista de torrents só abre no play. */
export default function PartyMovieDetail({ plugin, item, onBack, onWatch, queueMode = false, onQueue }: PartyMovieDetailProps) {
  const [sources, setSources] = useState<DiscoveredPlaybackSource[] | null>(null);
  const [errors, setErrors] = useState<Array<{ provider: string; message: string; count: number }>>([]);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState(0);
  const [shape, setShape] = useState<TitleShape | null>(null);
  const [season, setSeason] = useState<number | null>(null);
  const [episodeId, setEpisodeId] = useState<string | null>(null);
  const [sourceReload, setSourceReload] = useState(0);
  const [openedScope, setOpenedScope] = useState<string | null>(null);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [entryReady, setEntryReady] = useState(false);
  const [known, setKnown] = useState<Record<string, PlaybackSourceDiscovery | { error: string }>>({});
  const seriesHint = isSeriesType(item.stremio?.type);
  const kind = shape?.kind ?? (seriesHint ? 'series' : 'movie');
  const episode = useMemo(
    () => shape?.episodes.find((entry) => entry.id === episodeId) ?? null,
    [shape, episodeId],
  );
  const playbackItem = useMemo(() => playbackTarget(item, kind, episode), [item, kind, episode]);
  const opener = shape?.episodes.find((entry) => entry.season === season) ?? shape?.episodes.find((entry) => entry.season > 0) ?? null;
  const sourceScope = kind === 'series'
    ? (episodeId ? `${item.id}:${episodeId}` : '')
    : `movie:${plugin.id}:${item.id}`;
  const sourcesOpen = openedScope === sourceScope && sourceScope !== '';
  const playbackKey = playbackItem ? playbackSourceKey(plugin.id, playbackItem) : '';
  const warmed = playbackKey ? known[playbackKey] : undefined;
  const warmedDiscovery = warmed && 'sources' in warmed ? warmed : null;
  const visibleSources = loadedFor === sourceScope ? sources : (sourcesOpen && warmedDiscovery ? warmedDiscovery.sources : null);
  const visibleErrors = loadedFor === sourceScope ? errors : (sourcesOpen && warmedDiscovery ? warmedDiscovery.errors : []);
  const visibleError = loadedFor === sourceScope ? error : (sourcesOpen && warmed && 'error' in warmed ? warmed.error : null);

  useEffect(() => {
    let cancelled = false;
    setShape(null);
    setSeason(null);
    setEpisodeId(null);
    setOpenedScope(null);
    setEntryReady(false);
    setKnown({});
    const load = plugin.title;
    if (!load) {
      setShape({ kind: seriesHint ? 'series' : 'movie', episodes: [] });
      return;
    }
    load(item)
      .then((next) => {
        if (cancelled) return;
        const resolved = next ?? { kind: seriesHint ? 'series' as const : 'movie' as const, episodes: [] };
        setShape(resolved);
        if (resolved.kind !== 'series') return;
        const firstSeason = resolved.episodes.find((entry) => entry.season > 0)?.season ?? resolved.episodes[0]?.season ?? null;
        setSeason(firstSeason);
      })
      .catch(() => {
        if (!cancelled) setShape({ kind: seriesHint ? 'series' : 'movie', episodes: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [plugin, item, seriesHint]);

  const lookupEpisode = episode ?? opener;
  const lookupItem = useMemo(() => {
    if (shape?.kind === 'series' || (!shape && seriesHint)) {
      if (!shape || shape.kind !== 'series' || !lookupEpisode) return null;
      return playbackTarget(item, 'series', lookupEpisode);
    }
    return item;
  }, [shape, seriesHint, lookupEpisode, item]);
  const lookupKey = lookupItem ? playbackSourceKey(plugin.id, lookupItem) : '';

  useEffect(() => {
    if (seriesHint && !shape) return;
    if (!lookupItem || !lookupKey) {
      if (shape) setEntryReady(true);
      return;
    }
    let cancelled = false;
    loadPlaybackSources(plugin, lookupItem)
      .then((result) => {
        if (cancelled) return;
        setKnown((prev) => ({ ...prev, [lookupKey]: result }));
        setEntryReady(true);
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        const message = reason instanceof Error ? reason.message : 'Não consegui procurar fontes para esse título.';
        setKnown((prev) => ({ ...prev, [lookupKey]: { error: message } }));
        setEntryReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [plugin, lookupItem, lookupKey, seriesHint, shape]);

  useEffect(() => {
    if (!sourcesOpen || !shape) return;
    if (!playbackItem) {
      setLoadedFor(sourceScope);
      setSources([]);
      setErrors([]);
      setError(null);
      return;
    }
    const key = playbackSourceKey(plugin.id, playbackItem);
    const warmed = peekPlaybackSources(key);
    if (warmed) {
      setLoadedFor(sourceScope);
      setSources(warmed.sources);
      setErrors(warmed.errors);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoadedFor(null);
    setSources(null);
    setErrors([]);
    setError(null);
    setSelected(0);
    loadPlaybackSources(plugin, playbackItem)
      .then((result) => {
        if (cancelled) return;
        setKnown((prev) => ({ ...prev, [key]: result }));
        setLoadedFor(sourceScope);
        setSources(result.sources);
        setErrors(result.errors);
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setLoadedFor(sourceScope);
        setError(reason instanceof Error ? reason.message : 'Não consegui procurar fontes para esse título.');
      });
    return () => {
      cancelled = true;
    };
  }, [plugin, playbackItem, shape, sourceReload, sourcesOpen, sourceScope]);

  const title = item.year ? `${item.title} (${item.year})` : item.title;
  const watchTitle = episode ? `${item.title} — ${episodeHeading(episode)}` : title;
  const chosen = visibleSources?.[selected]?.source;
  const searching = sourcesOpen && visibleSources == null && !visibleError;
  const hero = (episode?.thumbnail && !shape?.background && !item.background ? episode.thumbnail : undefined) || shape?.background || item.background || shape?.poster || item.poster;
  const logo = shape?.logo || item.logo;
  const showSources = kind !== 'series' || Boolean(episode);
  const episodeView = kind === 'series' && Boolean(episode);
  const playLabel = episode ? `Assistir S${episode.season} E${episode.episode}` : 'Assistir com a sala';
  const seasonCount = seasonNumbers(shape?.episodes ?? []).filter((number) => number > 0).length;
  const waiting = !entryReady || searching;

  function goBack() {
    if (episodeView) {
      setEpisodeId(null);
      setOpenedScope(null);
      return;
    }
    onBack();
  }

  function openSources(scope = sourceScope) {
    if (!scope) return;
    setOpenedScope(scope);
  }

  function playSelected() {
    if (!sourcesOpen) {
      openSources();
      return;
    }
    if (chosen) onWatch(chosen, watchTitle);
    else setSourceReload((value) => value + 1);
  }

  function queueSelected(position: 'next' | 'end') {
    if (!sourcesOpen) {
      openSources();
      return;
    }
    if (chosen) onQueue?.(chosen, watchTitle, position);
    else setSourceReload((value) => value + 1);
  }

  return (
    <div className="absolute inset-0 overflow-hidden">
      {hero && (
        <img src={hero} alt="" referrerPolicy="no-referrer" aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full object-cover object-center" />
      )}
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-background from-20% via-background/75 to-transparent" />
      <div className="relative flex h-full w-full flex-col overflow-auto md:flex-row">
      <div className={`relative flex min-w-0 flex-1 flex-col gap-4 px-6 pb-6 md:px-10 ${episodeView ? 'justify-center pt-6' : 'pt-16'}`}>
        <div className="flex gap-5">
          <div className="min-w-0">
            {logo ? (
              <img src={logo} alt={item.title} referrerPolicy="no-referrer" className="max-h-32 max-w-md object-contain object-left" />
            ) : (
              <h1 className="break-words text-hero font-bold text-on-surface">{item.title}</h1>
            )}
            {episodeView && episode ? (
              <p className="mt-4 text-title font-semibold text-white">{episodeHeading(episode)}</p>
            ) : null}
            {!episodeView && kind === 'series' && (
              <>
                <p className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-label font-semibold text-white">
                  {item.year ? <span>{item.year}</span> : null}
                  {seasonCount > 0 ? <span>{seasonCount === 1 ? '1 temporada' : `${seasonCount} temporadas`}</span> : null}
                  {shape?.ageRating ? <span className="rounded border border-white/50 px-1.5 py-0.5 text-micro font-bold">{shape.ageRating}</span> : null}
                  {shape?.imdbRating ? <span className="rounded bg-[#f5c518] px-1.5 py-0.5 text-micro font-bold text-black">IMDb {shape.imdbRating}</span> : null}
                </p>
                {item.genres?.length ? <p className="mt-2 text-label text-white/80">{item.genres.join(' · ')}</p> : null}
                {item.description ? <p className="mt-3 max-w-xl text-label leading-relaxed text-white/75">{item.description}</p> : null}
                {opener && (
                  <button
                    type="button"
                    onClick={() => {
                      setEpisodeId(opener.id);
                      openSources(`${item.id}:${opener.id}`);
                    }}
                    className="mt-5 w-full max-w-xl rounded-full bg-white py-3 text-body font-bold text-black hover:scale-[1.01]"
                  >
                    ▶ Assistir S{opener.season} E{opener.episode}
                  </button>
                )}
              </>
            )}
            {!episodeView && kind !== 'series' && (
            <>
            <p className="mt-3 flex flex-wrap gap-x-5 text-callout font-semibold text-on-surface">
              {item.runtime ? <span>{item.runtime} min</span> : null}
              {item.year ? <span>{item.year}</span> : null}
              <span>Filme</span>
              {shape?.imdbRating ? <span>IMDb {shape.imdbRating}</span> : null}
              <span className="font-normal text-on-surface-variant">via {plugin.name}</span>
            </p>
            {item.genres?.length ? (
              <>
                <p className="mt-4 text-caption uppercase tracking-wide text-subtle">Gêneros</p>
                <div className="mt-1 flex flex-wrap gap-2">
                  {item.genres.map((genre) => (
                    <span key={genre} className="rounded-full bg-surface-container-highest px-3 py-1 text-label text-on-surface-variant">{genre}</span>
                  ))}
                </div>
              </>
            ) : null}
            {item.description ? (
              <>
                <p className="mt-4 text-caption uppercase tracking-wide text-subtle">Resumo</p>
                <p className="mt-1 max-w-xl text-callout leading-relaxed text-on-surface-variant">{item.description}</p>
              </>
            ) : null}
            </>
            )}
          </div>
        </div>
        {(episodeView || kind !== 'series') && (
        <div className="flex flex-wrap gap-2">
          {queueMode ? (
            <>
              <button
                type="button"
                disabled={searching}
                aria-expanded={sourcesOpen}
                onClick={() => queueSelected('next')}
                className="rounded-full bg-white px-6 py-3 text-body font-bold text-black transition-transform duration-quick hover:scale-[1.03] disabled:opacity-40"
              >
                ▶ Tocar em seguida
              </button>
              <button
                type="button"
                disabled={searching}
                aria-expanded={sourcesOpen}
                onClick={() => queueSelected('end')}
                className="rounded-full border border-line bg-surface px-6 py-3 text-body font-semibold text-on-surface transition-colors hover:bg-surface-container disabled:opacity-40"
              >
                + Adicionar ao final
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={searching}
              aria-expanded={sourcesOpen}
              onClick={playSelected}
              className="rounded-full bg-white px-8 py-3 text-body font-bold text-black transition-transform duration-quick hover:scale-[1.03] disabled:opacity-40"
            >
              ▶ {playLabel}
            </button>
          )}
        </div>
        )}
        {kind === 'series' && !episodeView && (
          shape
            ? (
              <SeriesEpisodes
                episodes={shape.episodes}
                poster={item.poster}
                season={season}
                episodeId={null}
                onSeason={setSeason}
                onEpisode={setEpisodeId}
              />
            )
            : <p className="text-label text-on-surface-variant">Carregando temporadas…</p>
        )}
      </div>

      {sourcesOpen && showSources && (
      <aside className="relative flex w-full shrink-0 flex-col border-t border-line bg-surface/55 p-4 backdrop-blur-md md:h-full md:w-[26rem] md:overflow-hidden md:border-l md:border-t-0">
        {visibleError && <p role="alert" className="mb-3 text-label text-red-200">{visibleError}</p>}
        {visibleSources && visibleSources.length === 0 && (
          <p role="status" className="text-label text-on-surface-variant">
            Nenhuma fonte compatível foi encontrada. Verifique se há addons instalados com suporte a meta ou stream para este tipo de título.
          </p>
        )}
        {visibleSources && visibleSources.length > 0 && (
          <PartySourceList
            sources={visibleSources}
            selected={selected}
            onSelect={setSelected}
            onRefresh={() => {
              if (playbackItem) {
                const key = playbackSourceKey(plugin.id, playbackItem);
                dropPlaybackSources(key);
                setKnown((prev) => {
                  if (!(key in prev)) return prev;
                  const next = { ...prev };
                  delete next[key];
                  return next;
                });
              }
              setLoadedFor(null);
              setSources(null);
              setSourceReload((value) => value + 1);
            }}
          />
        )}
        {visibleErrors.length > 0 && (
          <details className="mt-3 shrink-0 text-caption text-subtle">
            <summary className="cursor-pointer">Diagnóstico ({visibleErrors.reduce((total, entry) => total + entry.count, 0)} instâncias · {visibleErrors.length} ocorrências agrupadas)</summary>
            <ul className="mt-2 flex flex-col gap-2">
              {visibleErrors.map((entry, index) => (
                <li key={`${entry.provider}:${index}`}>
                  <span className="font-semibold">{entry.provider}{entry.count > 1 ? ` (×${entry.count})` : ''}:</span> {entry.message}
                </li>
              ))}
            </ul>
          </details>
        )}
      </aside>
      )}
      </div>
      {waiting && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/60 px-6 backdrop-blur-sm">
          <div role="status" aria-live="polite" className="flex max-w-sm flex-col items-center gap-4 rounded-2xl border border-line bg-surface/95 px-6 py-5 text-center shadow-modal">
            <Icon name="sync" size={28} className="animate-spin text-on-surface" />
            <p className="text-body text-on-surface">Procurando fontes nos addons instalados…</p>
          </div>
        </div>
      )}
      <button type="button" onClick={goBack} aria-label="Voltar" className="absolute left-6 top-6 z-40 grid h-10 w-10 place-items-center rounded-full bg-black/45 text-white hover:bg-black/65 md:left-10">
        <Icon name="arrow_back" size={18} />
      </button>
    </div>
  );
}
