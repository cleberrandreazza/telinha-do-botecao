import { useCallback, useEffect, useState } from 'react';
import { giphyConfigured, searchChatGifs, type ChatGifHit } from '../lib/chatGifSearch';

interface ChatGifPickerProps {
  busy: boolean;
  onClose: () => void;
  onPickUrl: (url: string) => void;
  onPickFile: () => void;
}

export default function ChatGifPicker({ busy, onClose, onPickUrl, onPickFile }: ChatGifPickerProps) {
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<ChatGifHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const searchEnabled = giphyConfigured();

  const runSearch = useCallback(async (text: string) => {
    if (!searchEnabled) return;
    const q = text.trim();
    if (!q) {
      setHits([]);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      setHits(await searchChatGifs(q, 15));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Não foi possível buscar GIFs');
      setHits([]);
    } finally {
      setLoading(false);
    }
  }, [searchEnabled]);

  useEffect(() => {
    if (!searchEnabled) return;
    const timer = window.setTimeout(() => {
      void runSearch(query);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [query, runSearch, searchEnabled]);

  return (
    <div
      className="absolute left-0 bottom-full mb-2 w-[min(100vw-2rem,18rem)] max-h-[min(70vh,22rem)] rounded-2xl border border-[#272a37] bg-[#18191c] shadow-2xl z-50 flex flex-col overflow-hidden"
      role="dialog"
      aria-label="Enviar GIF"
    >
      <div className="flex items-center gap-2 px-3 py-2 border-b border-[#272a37] shrink-0">
        <span className="material-symbols-outlined text-[18px] text-on-surface-variant">gif_box</span>
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={searchEnabled ? 'Buscar GIF…' : 'Busca indisponível'}
          disabled={!searchEnabled || busy}
          className="flex-1 min-w-0 bg-transparent border-0 text-[13px] text-on-surface placeholder:text-outline focus:outline-none disabled:opacity-50"
        />
        <button
          type="button"
          onClick={onClose}
          className="w-7 h-7 rounded-lg flex items-center justify-center text-outline hover:text-on-surface hover:bg-white/5 cursor-pointer"
          aria-label="Fechar"
        >
          <span className="material-symbols-outlined text-[18px]">close</span>
        </button>
      </div>
      {!searchEnabled ? (
        <p className="px-3 py-2 text-[11px] text-on-surface-variant leading-snug">
          Defina <code className="text-[10px]">VITE_GIPHY_API_KEY</code> para buscar online ou escolha um arquivo <code className="text-[10px]">.gif</code> local.
        </p>
      ) : null}
      {error ? <p className="px-3 py-1.5 text-[11px] text-error">{error}</p> : null}
      <div className="flex-1 min-h-0 overflow-y-auto p-2 grid grid-cols-3 gap-1.5">
        {loading && hits.length === 0 ? (
          <p className="col-span-3 text-center text-[11px] text-outline py-4">Buscando…</p>
        ) : null}
        {!loading && searchEnabled && query.trim() && hits.length === 0 ? (
          <p className="col-span-3 text-center text-[11px] text-outline py-4">Nenhum resultado</p>
        ) : null}
        {hits.map((hit) => (
          <button
            key={hit.id}
            type="button"
            disabled={busy}
            title={hit.title}
            onClick={() => onPickUrl(hit.url)}
            className="aspect-square rounded-lg overflow-hidden border border-transparent hover:border-primary/50 focus:border-primary/60 cursor-pointer disabled:opacity-40 bg-black/40"
          >
            <img src={hit.previewUrl} alt="" className="w-full h-full object-cover" loading="lazy" />
          </button>
        ))}
      </div>
      <button
        type="button"
        disabled={busy}
        onClick={onPickFile}
        className="shrink-0 m-2 py-2 rounded-lg border border-[#272a37] text-[12px] font-semibold text-on-surface hover:bg-white/[0.06] disabled:opacity-40 cursor-pointer"
      >
        Escolher arquivo .gif…
      </button>
    </div>
  );
}