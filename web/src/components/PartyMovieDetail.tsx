import { useEffect, useState } from 'react';
import type { PartyPlugin, PluginItem, PluginSource } from '../lib/party/plugins';

interface PartyMovieDetailProps {
  plugin: PartyPlugin;
  item: PluginItem;
  onBack: () => void;
  onWatch: (source: PluginSource, title: string) => void;
  queueMode?: boolean;
  onQueue?: (source: PluginSource, title: string, position: 'next' | 'end') => void;
}

/** Detalhe do filme: dados à esquerda, fontes que tocam aqui à direita. */
export default function PartyMovieDetail({ plugin, item, onBack, onWatch, queueMode = false, onQueue }: PartyMovieDetailProps) {
  const [sources, setSources] = useState<PluginSource[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setSources(null);
    setError(null);
    plugin
      .sources(item)
      .then((found) => {
        if (!cancelled) setSources(found);
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : 'Não consegui abrir esse filme.');
      });
    return () => {
      cancelled = true;
    };
  }, [plugin, item]);

  const title = item.year ? `${item.title} (${item.year})` : item.title;
  const chosen = sources?.[selected];

  return (
    <div className="relative flex h-full w-full flex-col overflow-auto md:flex-row">
      {item.poster && (
        <img src={item.poster} alt="" referrerPolicy="no-referrer" aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-0 h-full w-full object-cover object-top opacity-50 md:w-3/4" />
      )}
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-background via-background/85 to-transparent" />
      <div className="relative flex min-w-0 flex-1 flex-col gap-4 px-6 pb-6 pt-8 md:px-10">
        <button type="button" onClick={onBack} className="self-start text-label text-on-surface-variant hover:text-on-surface">
          ← Voltar
        </button>
        <div className="flex gap-5 pt-10">
          
          <div className="min-w-0">
            <h1 className="break-words text-hero font-bold text-on-surface">{item.title}</h1>
            <p className="mt-3 flex flex-wrap gap-x-5 text-callout font-semibold text-on-surface">
              {item.runtime ? <span>{item.runtime} min</span> : null}
              {item.year ? <span>{item.year}</span> : null}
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
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {queueMode ? (
            <>
              <button
                type="button"
                disabled={!chosen}
                onClick={() => chosen && onQueue?.(chosen, title, 'next')}
                className="rounded-full bg-white px-6 py-3 text-body font-bold text-black transition-transform duration-quick hover:scale-[1.03] disabled:opacity-40"
              >
                ▶ Tocar em seguida
              </button>
              <button
                type="button"
                disabled={!chosen}
                onClick={() => chosen && onQueue?.(chosen, title, 'end')}
                className="rounded-full border border-line bg-surface px-6 py-3 text-body font-semibold text-on-surface transition-colors hover:bg-surface-container disabled:opacity-40"
              >
                + Adicionar ao final
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={!chosen}
              onClick={() => chosen && onWatch(chosen, title)}
              className="rounded-full bg-white px-8 py-3 text-body font-bold text-black transition-transform duration-quick hover:scale-[1.03] disabled:opacity-40"
            >
              ▶ Assistir com a sala
            </button>
          )}
        </div>
      </div>

      <aside className="relative w-full shrink-0 border-t border-line bg-surface/80 p-5 backdrop-blur md:w-96 md:border-l md:border-t-0">
        <h2 className="text-caption font-bold uppercase tracking-wide text-on-surface-variant">Fontes</h2>
        {error && <p role="alert" className="mt-3 text-label text-red-200">{error}</p>}
        {!sources && !error && <p className="mt-3 text-label text-on-surface-variant">Procurando fontes…</p>}
        <ul className="mt-3 flex flex-col gap-2">
          {sources?.map((source, index) => (
            <li key={source.url || `${source.infoHash ?? 'fonte'}:${source.fileIdx ?? 0}:${index}`}>
              <button
                type="button"
                onClick={() => setSelected(index)}
                className={`w-full rounded-xl border px-3 py-2 text-left ${
                  index === selected ? 'border-primary/50 bg-surface-container-high' : 'border-line bg-surface-container hover:border-line-strong'
                }`}
              >
                <span className="block text-body font-semibold text-on-surface">{plugin.name}</span>
                <span className="block text-label text-on-surface-variant">{source.label}</span>
              </button>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-caption text-subtle">MP4, WebM, HLS ou infoHash, com legenda .vtt quando o addon manda. No app desktop o arquivo único toca neste computador; HLS abre direto no player.</p>
      </aside>
    </div>
  );
}
