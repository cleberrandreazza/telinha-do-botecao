import { useEffect, useState } from 'react';
import { episodeItem, setPartyEpisode, withOriginalLang, type PartyCatalogContext } from '../lib/party/partyCatalog';
import { loadPlaybackSources } from '../lib/party/playbackSourceCache';
import type { DiscoveredPlaybackSource } from '../lib/party/sourceDiscovery';
import { episodeDate, episodeHeading, seasonNumbers, type SeriesEpisode } from '../lib/party/titleShape';
import type { PluginSource } from '../lib/party/plugins';
import PartySourceList from './PartySourceList';
import Icon from './ui/Icon';
import { FeedbackBanner } from './ui/FeedbackBanner';

interface PartyPlaybackSheetsProps {
  mode: 'episodes' | 'sources';
  context: PartyCatalogContext;
  partyId: string;
  onClose: () => void;
  onPickSource: (source: PluginSource, title: string, overview?: string) => void;
  onShowSources?: () => void;
}

export default function PartyPlaybackSheets({ mode, context, partyId, onClose, onPickSource, onShowSources }: PartyPlaybackSheetsProps) {
  const episodes = context.shape?.kind === 'series' ? context.shape.episodes : [];
  const seasons = seasonNumbers(episodes).filter((number) => number > 0);
  const current = episodes.find((episode) => episode.id === context.episodeId) ?? null;
  const [season, setSeason] = useState(current?.season ?? seasons[0] ?? 1);
  const [episodeId, setEpisodeId] = useState(context.episodeId);
  const [sources, setSources] = useState<DiscoveredPlaybackSource[] | null>(null);
  const [selected, setSelected] = useState(-1);
  const [error, setError] = useState<string | null>(null);
  const visible = episodes.filter((episode) => episode.season === season);
  const picked = episodes.find((episode) => episode.id === episodeId) ?? current;
  // Filme não tem episódio: as fontes são do próprio título.
  const isSeries = context.shape?.kind === 'series';
  const target = picked ? episodeItem(context.item, picked) : isSeries ? null : context.item;
  const targetKey = target ? `${target.stremio?.id ?? target.id}` : null;

  useEffect(() => {
    if (mode !== 'sources' || !target) {
      setSources(null);
      return;
    }
    let cancelled = false;
    setSources(null);
    setError(null);
    setSelected(-1);
    loadPlaybackSources(context.plugin, target)
      .then((result) => {
        if (!cancelled) setSources(result.sources);
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : 'Não consegui procurar fontes.');
      });
    return () => {
      cancelled = true;
    };
  }, [mode, targetKey, context.plugin, context.item]);

  function chooseEpisode(episode: SeriesEpisode) {
    setEpisodeId(episode.id);
    setPartyEpisode(partyId, episode.id);
  }

  function chooseSource(index: number) {
    const source = sources?.[index]?.source;
    if (!source || !target) return;
    setSelected(index);
    onPickSource(withOriginalLang(source, context.shape), target.title, picked?.overview || context.item.description);
    onClose();
  }

  return (
    <div className="absolute inset-0 z-50 flex items-end justify-center bg-black/55 p-4 sm:items-center">
      <section className="flex max-h-full w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-modal">
        <header className="flex items-center justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <h2 className="text-title font-semibold text-on-surface">{mode === 'episodes' ? 'Episódios' : 'Fontes'}</h2>
            {picked ? <p className="truncate text-label text-on-surface-variant">{episodeHeading(picked)}</p> : null}
          </div>
          <button type="button" onClick={onClose} className="rounded-full px-3 py-2 text-label text-on-surface hover:bg-surface-container">
            Fechar
          </button>
        </header>
        {mode === 'episodes' ? (
          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
            <div className="flex gap-2 overflow-x-auto pb-3">
              {seasons.map((number) => (
                <button
                  key={number}
                  type="button"
                  aria-pressed={number === season}
                  onClick={() => setSeason(number)}
                  className={`shrink-0 rounded-full px-4 py-2 text-label font-semibold ${number === season ? 'bg-white text-black' : 'bg-surface-container text-on-surface'}`}
                >
                  Temporada {number}
                </button>
              ))}
            </div>
            <ul className="flex flex-col gap-2">
              {visible.map((episode) => {
                const active = episode.id === episodeId;
                return (
                  <li key={episode.id}>
                    <button
                      type="button"
                      aria-pressed={active}
                      onClick={() => chooseEpisode(episode)}
                      className={`flex w-full gap-3 rounded-2xl p-2 text-left ${active ? 'bg-surface-container-highest ring-1 ring-white/70' : 'bg-surface-container hover:bg-surface-container-high'}`}
                    >
                      {episode.thumbnail ? (
                        <img src={episode.thumbnail} alt="" referrerPolicy="no-referrer" className="h-20 w-36 shrink-0 rounded-xl object-cover" />
                      ) : (
                        <span className="grid h-20 w-36 shrink-0 place-items-center rounded-xl bg-surface-container-highest text-label text-on-surface-variant">
                          S{episode.season} E{episode.episode}
                        </span>
                      )}
                      <span className="min-w-0">
                        <span className="block text-label font-bold text-on-surface">{episode.title}</span>
                        {episode.released ? <span className="mt-0.5 block text-caption text-on-surface-variant">{episodeDate(episode.released)}</span> : null}
                        {episode.overview ? <span className="mt-1 line-clamp-2 block text-caption text-on-surface-variant">{episode.overview}</span> : null}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
            {picked && onShowSources && (
              <button type="button" onClick={onShowSources} className="mt-3 w-full rounded-full bg-white py-3 text-body font-bold text-black">
                Ver fontes de {episodeHeading(picked)}
              </button>
            )}
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col px-4 pb-4">
            {error && <FeedbackBanner tone="error" message={error} className="mb-2" />}
            {sources == null && (
              <p className="flex items-center gap-2 py-8 text-label text-on-surface-variant">
                <Icon name="sync" size={18} className="animate-spin" />
                Procurando fontes…
              </p>
            )}
            {sources && sources.length === 0 && <p className="py-6 text-label text-on-surface-variant">{isSeries ? 'Nenhuma fonte compatível para este episódio.' : 'Nenhuma fonte compatível para este título.'}</p>}
            {sources && sources.length > 0 && (
              <PartySourceList sources={sources} selected={selected} onSelect={chooseSource} />
            )}
          </div>
        )}
      </section>
    </div>
  );
}
