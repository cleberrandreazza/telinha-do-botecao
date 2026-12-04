import { useEffect, useMemo, useRef, useState } from 'react';
import { formatWarning } from '../lib/party/partyFormats';
import { loadInstalledPlugins, PARTY_PLUGINS_CHANGED_EVENT, pluginKey, toPlugin, type PartyCatalogQuery, type PartyPlugin, type PluginItem } from '../lib/party/plugins';
import Button from './ui/Button';

interface PartyNewSessionProps {
  onBack: () => void;
  onPickFile: (file: File) => void;
  onPickUrl: (url: string, title?: string) => void;
  onOpenItem: (plugin: PartyPlugin, item: PluginItem) => void;
  /** Abre Configurações > Watch party (plugins). */
  onOpenSettings?: () => void;
  error?: string | null;
  queueMode?: boolean;
}

const ACCEPT = 'video/*,.mkv,.mp4,.webm,.mov,.m4v';

export function Poster({ item, className = '' }: { item: PluginItem; className?: string }) {
  const [broken, setBroken] = useState(false);
  return (
    <div className={`relative overflow-hidden rounded-xl border border-line bg-gradient-to-br from-surface-container-highest to-surface-container-lowest ${className}`}>
      {item.poster && !broken && (
        <img
          src={item.poster}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setBroken(true)}
          className="absolute inset-0 h-full w-full object-cover"
        />
      )}
      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 to-transparent p-2 pt-8">
        <p className="line-clamp-2 text-label font-semibold text-white">{item.title}</p>
        {item.year ? <p className="text-caption text-white/70">{item.year}</p> : null}
      </div>
    </div>
  );
}

interface CatalogRow {
  key: string;
  title: string;
  plugin: PartyPlugin;
  supportsSearch: boolean;
  supportsSkip: boolean;
  genres: string[];
  load: (input?: PartyCatalogQuery) => Promise<PluginItem[]>;
}

const CATALOGS_ON_SCREEN = 8;

/** Nova sessão: arquivo, link ou catálogo dos plugins que a pessoa instalou. */
export default function PartyNewSession({ onBack, onPickFile, onPickUrl, onOpenItem, onOpenSettings, error = null, queueMode = false }: PartyNewSessionProps) {
  const [installed, setInstalled] = useState(() => loadInstalledPlugins());
  const plugins = useMemo(() => installed.map((item) => ({ key: pluginKey(item), plugin: toPlugin(item) })), [installed]);
  const catalogs = useMemo(() => plugins.flatMap(({ key, plugin }) => catalogRows(key, plugin)), [plugins]);
  const [query, setQuery] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [genres, setGenres] = useState<Record<string, string>>({});
  const [rows, setRows] = useState<Record<string, { items: PluginItem[]; loading: boolean; error: string | null; exhausted: boolean }>>({});
  const [picked, setPicked] = useState<File | null>(null);
  const [showLink, setShowLink] = useState(queueMode);
  const [url, setUrl] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const visible = catalogs.filter((catalog) => (query.trim() ? catalog.supportsSearch : true));
  const shown = query.trim() || showAll ? visible : visible.slice(0, CATALOGS_ON_SCREEN);
  const shownKey = shown.map((catalog) => catalog.key).join('\n');
  const genreKey = shown.map((catalog) => genres[catalog.key] ?? '').join('\n');

  useEffect(() => {
    const refresh = () => setInstalled(loadInstalledPlugins());
    window.addEventListener(PARTY_PLUGINS_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(PARTY_PLUGINS_CHANGED_EVENT, refresh);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setRows(Object.fromEntries(shown.map((catalog) => [catalog.key, { items: [], loading: true, error: null, exhausted: false }])));
    const timer = window.setTimeout(() => {
      for (const catalog of shown) {
        catalog
          .load({ query, genre: genres[catalog.key] || undefined })
          .then((items) => !cancelled && setRows((prev) => ({ ...prev, [catalog.key]: { items, loading: false, error: null, exhausted: false } })))
          .catch((reason: unknown) => {
            if (cancelled) return;
            const message = reason instanceof Error ? reason.message : 'Falha na busca.';
            setRows((prev) => ({ ...prev, [catalog.key]: { items: [], loading: false, error: message, exhausted: false } }));
          });
      }
    }, query ? 400 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // shown e genres entram por shownKey/genreKey para não refazer a busca a cada render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownKey, genreKey, query]);

  const warning = picked ? formatWarning(picked.name) : null;
  const input = 'h-9 rounded-lg border border-line bg-surface-container px-3 text-body text-on-surface placeholder:text-subtle';

  return (
    <div className="flex h-full w-full flex-col overflow-auto px-6 pb-6 pt-8 md:px-10">
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={onBack} className="text-label text-on-surface-variant hover:text-on-surface">
          {queueMode ? '← Fila' : '← Início'}
        </button>
        <h1 className="text-title font-semibold text-on-surface">{queueMode ? 'Adicionar à fila' : 'Nova sessão'}</h1>
        <div className="flex-1" />
        {!queueMode && <Button variant="secondary" onClick={() => inputRef.current?.click()}>Arquivo do computador</Button>}
        <Button variant="secondary" onClick={() => setShowLink((value) => !value)}>Colar link</Button>
        {!queueMode && <input
          ref={inputRef}
          type="file"
          accept={ACCEPT}
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) setPicked(file);
            event.target.value = '';
          }}
        />}
      </div>

      {!queueMode && picked && (
        <div className="mt-4 rounded-xl border border-line bg-surface-container p-4">
          <p className="truncate text-body font-semibold text-on-surface" title={picked.name}>{picked.name}</p>
          <p className="mt-1 text-caption text-subtle">
            O arquivo fica no seu computador e é repartido entre quem entrar, então o seu upload não cresce com o tamanho da sala.
          </p>
          {warning && (
            <p role="status" className="mt-2 rounded-lg border border-amber-400/40 bg-amber-950/60 px-3 py-2 text-label text-amber-100">
              {warning}
            </p>
          )}
          <div className="mt-3 flex gap-2">
            <Button variant="primary" onClick={() => onPickFile(picked)}>Começar sessão</Button>
            <Button variant="ghost" onClick={() => setPicked(null)}>Cancelar</Button>
          </div>
        </div>
      )}

      {showLink && (
        <form
          className="mt-4 flex flex-wrap gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (url.trim()) onPickUrl(url.trim());
          }}
        >
          <input
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder={queueMode ? 'https://youtu.be/... ou link direto de vídeo' : 'https://…/filme.mp4 (link direto de MP4 ou WebM)'}
            aria-label="Link direto do vídeo"
            className={`${input} min-w-0 flex-1`}
          />
          <Button type="submit" variant="primary" disabled={!url.trim()}>{queueMode ? 'Adicionar à fila' : 'Começar sessão'}</Button>
        </form>
      )}

      {error && (
        <p role="alert" className="mt-3 rounded-lg border border-red-400/40 bg-red-950/50 px-3 py-2 text-label text-red-200">
          {error}
        </p>
      )}

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <div className="relative w-full max-w-md">
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Buscar filmes"
            aria-label="Buscar filmes"
            className="h-10 w-full rounded-full border border-line bg-surface-container px-4 text-body text-on-surface placeholder:text-subtle"
          />
        </div>
        <div className="flex-1" />
        {onOpenSettings && (
          <button
            type="button"
            onClick={onOpenSettings}
            className="rounded-full border border-line bg-surface-container-high px-3 py-1.5 text-label text-on-surface-variant hover:text-on-surface"
          >
            ⚙ Gerenciar plugins
          </button>
        )}
      </div>

      {plugins.length === 0 && (
        <p className="mt-6 text-body text-on-surface-variant">Nenhum plugin instalado. Instale um nas configurações, ou use um arquivo ou link.</p>
      )}
      {query.trim() && visible.length === 0 && plugins.length > 0 && (
        <p className="mt-6 text-body text-on-surface-variant">Nenhum catálogo instalado aceita busca. Tente outro termo ou escolha um catálogo sem filtro.</p>
      )}
      {shown.map((catalog) => {
        const row = rows[catalog.key];
        return (
          <section key={catalog.key} className="mt-6">
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="text-callout font-semibold text-on-surface">
                {query ? `Resultados em ${catalog.title}` : catalog.title}
              </h2>
              {catalog.genres.length > 0 && (
                <select
                  aria-label={`Gênero em ${catalog.title}`}
                  value={genres[catalog.key] ?? ''}
                  onChange={(event) => setGenres((prev) => ({ ...prev, [catalog.key]: event.target.value }))}
                  className="h-8 rounded-lg border border-line bg-surface-container px-2 text-label text-on-surface"
                >
                  <option value="">Todos</option>
                  {catalog.genres.map((genre) => (
                    <option key={genre} value={genre}>{genre}</option>
                  ))}
                </select>
              )}
            </div>
            {row?.error && <p role="alert" className="mt-2 text-label text-red-200">{row.error}</p>}
            {row?.loading && <p className="mt-3 text-label text-on-surface-variant">Buscando…</p>}
            {row && !row.loading && !row.error && row.items.length === 0 && (
              <p className="mt-3 text-label text-on-surface-variant">Nada encontrado.</p>
            )}
            <ul className="mt-3 flex gap-3 overflow-x-auto pb-2">
              {row?.items.map((item) => (
                <li key={`${catalog.key}:${item.id}`} className="w-36 shrink-0">
                  <button
                    type="button"
                    onClick={() => onOpenItem(catalog.plugin, item)}
                    className="block w-full text-left transition-transform duration-quick hover:scale-[1.04]"
                    title={item.title}
                  >
                    <Poster item={item} className="aspect-[2/3] w-full" />
                  </button>
                </li>
              ))}
            </ul>
            {catalog.supportsSkip && row && !row.loading && !row.exhausted && row.items.length > 0 && (
              <button
                type="button"
                className="mt-1 text-label text-on-surface-variant hover:text-on-surface"
                onClick={() => {
                  void catalog.load({ query, skip: row.items.length, genre: genres[catalog.key] || undefined }).then((extra) => {
                    setRows((prev) => {
                      const current = prev[catalog.key];
                      if (!current) return prev;
                      return { ...prev, [catalog.key]: { ...current, items: [...current.items, ...extra], exhausted: extra.length === 0 } };
                    });
                  }).catch((reason: unknown) => {
                    const message = reason instanceof Error ? reason.message : 'Falha ao carregar mais.';
                    setRows((prev) => ({ ...prev, [catalog.key]: { ...(prev[catalog.key] ?? { items: [], loading: false, exhausted: false }), error: message } }));
                  });
                }}
              >
                Carregar mais
              </button>
            )}
          </section>
        );
      })}
      {!query.trim() && !showAll && visible.length > CATALOGS_ON_SCREEN && (
        <button type="button" className="mt-4 text-label text-on-surface-variant hover:text-on-surface" onClick={() => setShowAll(true)}>
          Mostrar todos os catálogos ({visible.length})
        </button>
      )}
    </div>
  );
}

function catalogRows(key: string, plugin: PartyPlugin): CatalogRow[] {
  if (plugin.catalogs?.length) {
    return plugin.catalogs.map((catalog) => ({
      key: `${key}/${catalog.key}`,
      title: `${catalog.name} · ${plugin.name}`,
      plugin,
      supportsSearch: catalog.supportsSearch,
      supportsSkip: catalog.supportsSkip,
      genres: catalog.genres,
      load: (input) => catalog.load(input),
    }));
  }
  return [{
    key,
    title: plugin.name,
    plugin,
    supportsSearch: true,
    supportsSkip: false,
    genres: [],
    load: (input) => plugin.search(input?.query ?? ''),
  }];
}
