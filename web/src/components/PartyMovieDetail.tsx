import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { AnimatePresence, m } from 'motion/react';
import { slideMotion } from './motionSurfaces';
import { pluginSourceDesktopOnly } from '../lib/party/browserSupport';
import { isTauriDesktop } from '../lib/utils';
import {
  dropPlaybackSources,
  playbackSourceKey,
  playbackSourceWithSubtitles,
  watchPlaybackSources,
} from '../lib/party/playbackSourceCache';
import type { PartyPlugin, PluginItem, PluginSource } from '../lib/party/plugins';
import { type DiscoveredPlaybackSource, type PlaybackSourceDiscovery } from '../lib/party/sourceDiscovery';
import { stagePartyCatalog, withOriginalLang, type PartyCatalogContext } from '../lib/party/partyCatalog';
import type { PartyQueueArt } from '../lib/party/partyTypes';
import { episodeCode, episodeHeading, episodeRuntime, isSeriesType, seasonNumbers, type SeriesEpisode, type TitleShape } from '../lib/party/titleShape';
import SeriesEpisodes from './SeriesEpisodes';
import PartySourceList, { SourceCardSkeleton } from './PartySourceList';
import { friendlyCopy } from '../lib/friendlyMessage';
import Button from './ui/Button';
import Icon from './ui/Icon';
import IconButton from './ui/IconButton';
import { AppTitlebar } from './ui/AppWindowControls';

interface PartyMovieDetailProps {
  /** Reutiliza a barra da Room em vez de desenhar outra barra de janela. */
  embeddedInRoom?: boolean;
  plugin: PartyPlugin;
  item: PluginItem;
  onBack: () => void;
  onClose?: () => void;
  onWatch: (source: PluginSource, title: string, art?: { poster?: string; background?: string; logo?: string; overview?: string }) => void;
  queueMode?: boolean;
  /** `art` e `catalog` acompanham o item: a sessão troca para eles quando ele tocar. */
  onQueue?: (source: PluginSource, title: string, position: 'next' | 'end', extra: { art: PartyQueueArt; catalog: PartyCatalogContext }) => void;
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
export default function PartyMovieDetail({ embeddedInRoom = false, plugin, item, onBack, onClose, onWatch, queueMode = false, onQueue }: PartyMovieDetailProps) {
  const [sources, setSources] = useState<DiscoveredPlaybackSource[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState(-1);
  const [shape, setShape] = useState<TitleShape | null>(null);
  const [season, setSeason] = useState<number | null>(null);
  const [episodeId, setEpisodeId] = useState<string | null>(null);
  const [sourceReload, setSourceReload] = useState(0);
  const [openedScope, setOpenedScope] = useState<string | null>(null);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [slow, setSlow] = useState(false);
  const [opening, setOpening] = useState(false);
  const [queueMenu, setQueueMenu] = useState(false);
  const [fullText, setFullText] = useState(false);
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
  const visibleError = loadedFor === sourceScope ? error : (sourcesOpen && warmed && 'error' in warmed ? warmed.error : null);
  const sourceProblem = visibleError ? friendlyCopy(visibleError) : null;

  useEffect(() => {
    let cancelled = false;
    setShape(null);
    setSeason(null);
    setEpisodeId(null);
    setOpenedScope(null);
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
  const watchedItem = sourcesOpen ? playbackItem : lookupItem;

  useEffect(() => {
    if (!watchedItem) return undefined;
    const key = playbackSourceKey(plugin.id, watchedItem);
    const scope = sourceScope;
    return watchPlaybackSources(plugin, watchedItem, (update) => {
      setRefreshing(false);
      if ('error' in update) {
        setKnown((prev) => ({ ...prev, [key]: update }));
        if (scope) {
          setLoadedFor(scope);
          setSources([]);
          setError(update.error);
        }
        return;
      }
      setKnown((prev) => ({ ...prev, [key]: update.discovery }));
      if (!scope) return;
      setLoadedFor(scope);
      setSources(update.discovery.sources);
      setError(null);
    });
  }, [plugin, watchedItem, sourceScope, sourceReload]);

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
  const year = item.year ? String(item.year) : shape?.year;
  const runtime = episodeRuntime(item.runtime ? String(item.runtime) : shape?.runtime);
  const genres = item.genres?.length ? item.genres : shape?.genres ?? [];
  const description = shape?.description || item.description;
  const longText = (description?.length ?? 0) > 260;
  const metaPending = !shape && !description;
  const visibleErrors = sourcesOpen && warmedDiscovery ? warmedDiscovery.errors : [];
  const failedAddons = visibleErrors.length;

  useEffect(() => {
    setSlow(false);
    if (!searching) return;
    const timer = window.setTimeout(() => setSlow(true), 4000);
    return () => window.clearTimeout(timer);
  }, [searching]);

  useEffect(() => {
    setFullText(false);
    setQueueMenu(false);
  }, [item]);

  function goBack() {
    if (sourcesOpen) {
      closeSources();
      return;
    }
    onBack();
  }

  function closeSources() {
    setOpenedScope(null);
    if (episodeView) setEpisodeId(null);
    setLoadedFor(null);
    setSources(null);
    setError(null);
  }

  function openSources(scope = sourceScope) {
    if (!scope) return;
    setSelected(-1);
    setOpening(false);
    setLoadedFor(null);
    setSources(null);
    setError(null);
    setOpenedScope(scope);
  }

  function openEpisode(id: string) {
    setEpisodeId(id);
    openSources(`${item.id}:${id}`);
  }

  async function startWatch(picked: PluginSource) {
    if (opening) return;
    // Legendas chegam depois da lista de fontes: espera por elas antes de abrir.
    let source = picked;
    if (playbackKey) {
      setOpening(true);
      try {
        source = await playbackSourceWithSubtitles(playbackKey, picked);
      } finally {
        setOpening(false);
      }
    }
    stagePartyCatalog(catalogContext());
    onWatch(withOriginalLang(source, shape), watchTitle, watchArt());
  }

  function watchArt(): PartyQueueArt {
    return {
      poster: episode?.thumbnail || shape?.poster || item.poster,
      background: shape?.background || item.background,
      logo: shape?.logo || item.logo,
      overview: episode?.overview || item.description,
    };
  }

  function catalogContext(): PartyCatalogContext {
    return { plugin, item, shape, episodeId: episode?.id ?? null };
  }

  function refreshSources() {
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
    const hasList = Boolean(visibleSources?.length);
    setRefreshing(hasList);
    if (!hasList) {
      setLoadedFor(null);
      setSources(null);
      setError(null);
    }
    setSourceReload((value) => value + 1);
  }

  function pickSource(index: number) {
    const source = visibleSources?.[index]?.source;
    // Fonte só-torrent não abre no navegador (o cartão já aparece travado).
    if (source && !isTauriDesktop() && pluginSourceDesktopOnly(source)) return;
    setSelected(index);
    if (source && !queueMode) void startWatch(source);
  }

  function playSelected() {
    if (!sourcesOpen) {
      openSources();
      return;
    }
    if (chosen) void startWatch(chosen);
    else refreshSources();
  }

  function queueSelected(position: 'next' | 'end') {
    setQueueMenu(false);
    if (!sourcesOpen) {
      openSources();
      return;
    }
    if (!chosen) {
      refreshSources();
      return;
    }
    const extra = { art: watchArt(), catalog: catalogContext() };
    if (!playbackKey) {
      onQueue?.(withOriginalLang(chosen, shape), watchTitle, position, extra);
      return;
    }
    void playbackSourceWithSubtitles(playbackKey, chosen).then((source) => onQueue?.(withOriginalLang(source, shape), watchTitle, position, extra));
  }

  const actions = queueMode ? (
    <div className="relative flex items-center gap-2">
      <Button variant="primary" size="lg" icon="add" className="rounded-full px-7" onClick={() => queueSelected('end')}>
        Adicionar à fila
      </Button>
      <IconButton
        icon="more_horiz"
        label="Mais opções"
        variant="surface"
        size="lg"
        aria-haspopup="menu"
        aria-expanded={queueMenu}
        onClick={() => setQueueMenu((open) => !open)}
      />
      {queueMenu && (
        <>
          <button type="button" aria-hidden tabIndex={-1} className="fixed inset-0 z-40 cursor-default" onClick={() => setQueueMenu(false)} />
          <div role="menu" className="absolute left-0 top-full z-50 mt-2 min-w-56 animate-pop-in rounded-xl border border-line bg-surface-container-high p-1 shadow-float">
            <button type="button" role="menuitem" onClick={() => queueSelected('next')} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-body text-on-surface hover:bg-surface-container-highest">
              <Icon name="play_arrow" size={16} />
              Tocar em seguida
            </button>
          </div>
        </>
      )}
    </div>
  ) : (
    <Button variant="primary" size="lg" icon="play_arrow" loading={opening} className="min-w-[13rem] rounded-full px-8" onClick={playSelected}>
      {playLabel}
    </Button>
  );

  return (
    <div className="absolute inset-0 overflow-hidden bg-background">
      {onClose && !embeddedInRoom && !sourcesOpen && (
        <AppTitlebar onClose={onClose} tone="overlay" className="absolute inset-x-0 top-0 z-40 h-8" />
      )}
      {hero && (
        <img
          key={hero}
          src={hero}
          alt=""
          decoding="async"
          referrerPolicy="no-referrer"
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full animate-fade-in object-cover object-top"
        />
      )}
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-background from-15% via-background/70 via-50% to-background/10" />
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-2/3 bg-gradient-to-t from-background via-background/60 to-transparent" />
      <div className="relative flex h-full w-full flex-col overflow-auto md:flex-row md:overflow-hidden">
        <div className="relative min-w-0 flex-1 md:overflow-y-auto">
          <div
            key={episodeView ? episode?.id : 'title'}
            className={`flex min-h-full flex-col px-6 pb-10 pt-20 md:px-12 ${kind === 'series' && !episodeView ? '' : 'justify-end'} animate-rise-in`}
          >
            <div className="max-w-2xl">
              {logo ? (
                <img src={logo} alt={item.title} decoding="async" referrerPolicy="no-referrer" className="max-h-28 max-w-[min(22rem,100%)] object-contain object-left md:max-h-36" />
              ) : (
                <h1 className="line-clamp-3 break-words text-hero font-bold text-on-surface [text-wrap:balance]">{item.title}</h1>
              )}
              {episodeView && episode && (
                <p className="mt-4 text-title-lg font-semibold text-on-surface">{episodeHeading(episode)}</p>
              )}
              {!episodeView && (
                <>
                  <p className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-2 text-callout font-semibold text-on-surface">
                    {year ? <span>{year}</span> : null}
                    {kind === 'series' && seasonCount > 0 ? <span>{seasonCount === 1 ? '1 temporada' : `${seasonCount} temporadas`}</span> : null}
                    {kind !== 'series' && runtime ? <span>{runtime}</span> : null}
                    {shape?.ageRating ? <span className="rounded border border-on-surface/50 px-2 text-label font-bold leading-5">{shape.ageRating}</span> : null}
                    {shape?.imdbRating ? (
                      <span className="inline-flex items-center gap-2">
                        <span className="rounded bg-[#f5c518] px-1 text-micro font-black leading-4 text-black">IMDb</span>
                        {shape.imdbRating}
                      </span>
                    ) : null}
                    <span className="font-normal text-subtle">via {plugin.name}</span>
                  </p>
                  {genres.length > 0 && <p className="mt-2 text-body text-on-surface-variant">{genres.join(' · ')}</p>}
                  {metaPending ? (
                    <div aria-hidden className="mt-4 flex max-w-xl flex-col gap-2">
                      <div className="h-3.5 w-full animate-pulse rounded bg-surface-container-high" />
                      <div className="h-3.5 w-11/12 animate-pulse rounded bg-surface-container-high" />
                      <div className="h-3.5 w-2/3 animate-pulse rounded bg-surface-container-high" />
                    </div>
                  ) : description ? (
                    <div className="mt-4 max-w-xl">
                      <p className={`text-callout leading-relaxed text-on-surface/85 ${longText && !fullText ? 'line-clamp-4' : ''}`}>{description}</p>
                      {longText && (
                        <button type="button" onClick={() => setFullText((open) => !open)} className="mt-1 text-label font-semibold text-on-surface underline-offset-2 hover:underline">
                          {fullText ? 'Mostrar menos' : 'Ler mais'}
                        </button>
                      )}
                    </div>
                  ) : null}
                </>
              )}
              {episodeView && episode?.overview ? (
                <p className="mt-3 line-clamp-4 max-w-xl text-callout leading-relaxed text-on-surface/85">{episode.overview}</p>
              ) : null}
              {(episodeView || kind !== 'series') && (
                <div className="mt-7">
                  {queueMode || !sourcesOpen ? actions : !visibleSources?.length ? <div className="h-11" /> : (
                    <p className="flex h-11 items-center gap-2 text-body text-on-surface-variant">
                      <Icon name="chevron_right" size={16} />
                      Toque numa fonte ao lado para começar com a sala.
                    </p>
                  )}
                </div>
              )}
              {kind === 'series' && !episodeView && opener && (
                <div className="mt-7">
                  <Button
                    variant="primary"
                    size="lg"
                    icon="play_arrow"
                    className="min-w-[13rem] rounded-full px-8"
                    onClick={() => openEpisode(opener.id)}
                  >
                    {`Assistir S${opener.season} E${opener.episode}`}
                  </Button>
                </div>
              )}
            </div>
            {kind === 'series' && !episodeView && (
              shape
                ? (
                  <SeriesEpisodes
                    episodes={shape.episodes}
                    poster={item.poster}
                    season={season}
                    episodeId={null}
                    onSeason={setSeason}
                    onEpisode={openEpisode}
                  />
                )
                : (
                  <div aria-hidden className="mt-8 flex gap-3">
                    {[0, 1, 2, 3].map((index) => <div key={index} className="aspect-[2/3] w-32 animate-pulse rounded-lg bg-surface-container-high" />)}
                  </div>
                )
            )}
          </div>
        </div>

        <AnimatePresence>
        {sourcesOpen && showSources && (
          <m.aside
            {...slideMotion('right')}
            key="sources"
            aria-label="Escolha a fonte"
            className="relative flex w-full shrink-0 flex-col border-t border-line bg-surface-container-low p-4 md:my-4 md:mr-4 md:h-[calc(100%-2rem)] md:w-[26rem] md:rounded-3xl md:border md:shadow-modal"
          >
            <div className="mb-3 flex shrink-0 items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-title font-semibold text-on-surface">{queueMode ? 'Escolha a fonte' : 'Escolha a fonte para assistir'}</h2>
                <p className="truncate text-caption text-subtle">{watchTitle}</p>
              </div>
              <IconButton icon="close" label="Fechar fontes" size="sm" onClick={closeSources} />
            </div>

            {visibleError ? (
              <PanelMessage icon="error" title={sourceProblem?.rewritten ? sourceProblem.title : 'Não deu para buscar as fontes'} text={sourceProblem?.body ?? ''}>
                <Button variant="secondary" icon="sync" onClick={refreshSources}>Tentar de novo</Button>
              </PanelMessage>
            ) : searching ? (
              <div role="status" aria-live="polite" className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden">
                <p className="flex items-center gap-2 pb-1 text-label text-on-surface-variant">
                  <Icon name="sync" size={14} className="animate-spin" />
                  {slow ? 'Alguns addons estão demorando para responder…' : 'Procurando fontes nos addons instalados…'}
                </p>
                {[0, 1, 2, 3, 4].map((index) => <SourceCardSkeleton key={index} />)}
              </div>
            ) : visibleSources && visibleSources.length === 0 ? (
              <PanelMessage
                icon="search"
                title="Nenhuma fonte encontrada"
                text="Nenhum complemento trouxe um vídeo compatível. Tente atualizar ou escolha outro."
              >
                <Button variant="secondary" icon="sync" onClick={refreshSources}>Atualizar</Button>
              </PanelMessage>
            ) : visibleSources ? (
              <PartySourceList sources={visibleSources} selected={selected} onSelect={pickSource} onRefresh={refreshSources} refreshing={refreshing} opening={opening} />
            ) : null}

            {!visibleError && !searching && failedAddons > 0 && (
              <details open={visibleSources?.length === 0} className="mt-3 shrink-0 rounded-xl border border-line-soft bg-surface-container px-3 py-2 text-label text-on-surface-variant">
                <summary className="flex cursor-pointer list-none items-center gap-2">
                  <Icon name="warning" size={14} className="text-amber-300" />
                  <span className="flex-1">{failedAddons === 1 ? '1 addon não trouxe fontes' : `${failedAddons} addons não trouxeram fontes`}</span>
                  <Icon name="expand_more" size={14} />
                </summary>
                <ul className="mt-2 flex flex-col gap-2 text-caption">
                  {visibleErrors.map((entry, index) => (
                    <li key={`${entry.provider}:${index}`} className="[overflow-wrap:anywhere]">
                      <span className="font-semibold text-on-surface">{entry.provider}{entry.count > 1 ? ` (×${entry.count})` : ''}:</span> {friendlyCopy(entry.message).body}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </m.aside>
        )}
        </AnimatePresence>
      </div>
      <IconButton
        icon="arrow_back"
        label="Voltar"
        size="lg"
        onClick={goBack}
        wrapperClassName="!absolute left-6 top-6 z-40 md:left-12"
        className="bg-black/45 !text-white hover:bg-black/65"
      />
    </div>
  );
}

function PanelMessage({ icon, title, text, children }: { icon: string; title: string; text: string; children?: ReactNode }) {
  return (
    <div role="status" className="flex flex-1 flex-col items-center justify-center gap-3 px-4 py-10 text-center">
      <span className="grid h-12 w-12 place-items-center rounded-full bg-surface-container-high text-on-surface-variant">
        <Icon name={icon} size={22} />
      </span>
      <p className="text-callout font-semibold text-on-surface">{title}</p>
      <p className="max-w-xs text-label leading-relaxed text-on-surface-variant [overflow-wrap:anywhere]">{text}</p>
      {children}
    </div>
  );
}
