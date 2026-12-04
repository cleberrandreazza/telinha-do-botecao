import { episodeDate, episodeRating, episodeRuntime, seasonName, seasonNumbers, type SeriesEpisode } from '../lib/party/titleShape';
import { posterThumb } from '../lib/party/posterThumb';

interface SeriesEpisodesProps {
  episodes: SeriesEpisode[];
  poster?: string;
  season: number | null;
  episodeId: string | null;
  onSeason: (season: number) => void;
  onEpisode: (id: string) => void;
}

export default function SeriesEpisodes({ episodes, poster, season, episodeId, onSeason, onEpisode }: SeriesEpisodesProps) {
  const seasons = seasonNumbers(episodes);
  const visible = episodes.filter((episode) => episode.season === season);
  if (!seasons.length) {
    return <p className="text-label text-on-surface-variant">Esta série não trouxe a lista de episódios.</p>;
  }

  return (
    <div className="mt-6 flex flex-col gap-5">
      <div>
        <p className="text-title font-semibold text-on-surface">Temporadas</p>
        <div className="mt-3 flex gap-3 overflow-x-auto pb-1">
          {seasons.map((number) => {
            const cover = episodes.find((episode) => episode.season === number && episode.seasonPoster)?.seasonPoster || poster;
            const selected = number === season;
            return (
              <button
                key={number}
                type="button"
                aria-pressed={selected}
                onClick={() => onSeason(number)}
                className="w-32 shrink-0 text-center"
              >
                <span className={`block overflow-hidden rounded-lg bg-surface-container ${selected ? 'ring-2 ring-white' : 'ring-1 ring-white/15'}`}>
                  {cover ? (
                    <img src={posterThumb(cover)} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" className="aspect-[2/3] w-full object-cover" />
                  ) : (
                    <span className="flex aspect-[2/3] w-full items-center justify-center text-caption text-on-surface-variant">{number === 0 ? 'Esp.' : `T${number}`}</span>
                  )}
                </span>
                <span className={`mt-2 block text-label ${selected ? 'font-semibold text-white' : 'text-on-surface-variant'}`}>{seasonName(number)}</span>
              </button>
            );
          })}
        </div>
      </div>
      <div className="flex gap-4 overflow-x-auto pb-2">
        {visible.map((episode) => {
          const selected = episode.id === episodeId;
          const runtime = episodeRuntime(episode.runtime);
          const rating = episodeRating(episode.rating);
          const date = episodeDate(episode.released);
          return (
            <button
              key={episode.id}
              type="button"
              aria-pressed={selected}
              onClick={() => onEpisode(episode.id)}
              className="w-96 shrink-0 text-left"
            >
              <span className={`relative block overflow-hidden rounded-2xl bg-surface-container ${selected ? 'ring-2 ring-white' : ''}`}>
                {episode.thumbnail ? (
                  <img src={episode.thumbnail} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" className="aspect-video w-full object-cover" />
                ) : (
                  <span className="block aspect-video w-full" />
                )}
                <span className="absolute left-3 top-3 text-callout font-bold text-white drop-shadow-lg">
                  S{episode.season} E{episode.episode}
                </span>
              </span>
              <span className="mt-3 block px-1">
                <span className="line-clamp-2 block text-title font-bold text-white">{episode.title}</span>
                {(runtime || rating || date) && (
                  <span className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-body text-white/75">
                    {runtime ? <span>{runtime}</span> : null}
                    {rating ? (
                      <span className="inline-flex items-center gap-1.5">
                        <span className="rounded bg-[#f5c518] px-1 py-0.5 text-micro font-black leading-none text-black">IMDb</span>
                        <span className="font-semibold text-white">{rating}</span>
                      </span>
                    ) : null}
                    {date ? <span>{date}</span> : null}
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
