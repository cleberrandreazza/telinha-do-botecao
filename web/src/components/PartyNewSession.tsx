import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { loadContinueWatching, type ContinueWatchingEntry } from '../lib/party/continueWatching';
import { formatWarning } from '../lib/party/partyFormats';
import { loadInstalledPlugins, PARTY_PLUGINS_CHANGED_EVENT, pluginKey, toPlugin, type PartyCatalogQuery, type PartyPlugin, type PluginItem } from '../lib/party/plugins';
import { isSeriesType } from '../lib/party/titleShape';
import { posterThumb } from '../lib/party/posterThumb';
import Button from './ui/Button';
import Icon from './ui/Icon';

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
/** Títulos por fileira na lista. O catálogo inteiro abre no botão da fileira. */
const RAIL_LIMIT = 30;
/** Fileira e item fora da tela não são desenhados (o navegador reserva só o espaço). */
const OFFSCREEN_SECTION = { contentVisibility: 'auto', containIntrinsicSize: 'auto 300px' } as const;
const OFFSCREEN_TILE = { contentVisibility: 'auto', containIntrinsicSize: 'auto 280px' } as const;

export function Poster({ item, className = '' }: { item: PluginItem; className?: string }) {
  const [broken, setBroken] = useState(false);
  const kind = isSeriesType(item.stremio?.type) ? 'Série' : item.stremio?.type === 'movie' ? 'Filme' : null;
  return (
    <div className={`relative overflow-hidden rounded-xl border border-line bg-gradient-to-br from-surface-container-highest to-surface-container-lowest ${className}`}>
      {kind ? <span className="absolute left-2 top-2 z-10 rounded bg-black/70 px-1.5 py-0.5 text-micro font-semibold text-white">{kind}</span> : null}
      {item.poster && !broken && (
        <img
          src={posterThumb(item.poster)}
          alt=""
          loading="lazy"
          decoding="async"
          width={144}
          height={216}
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
  /** Nome do catálogo, sem o addon. */
  name: string;
  title: string;
  plugin: PartyPlugin;
  supportsSearch: boolean;
  supportsSkip: boolean;
  load: (input?: PartyCatalogQuery) => Promise<PluginItem[]>;
}

/** Nova sessão: arquivo, link ou catálogo dos plugins que a pessoa instalou. */
export default function PartyNewSession({ onBack, onPickFile, onPickUrl, onOpenItem, onOpenSettings, error = null, queueMode = false }: PartyNewSessionProps) {
  const [installed, setInstalled] = useState(() => loadInstalledPlugins());
  const plugins = useMemo(() => installed.map((item) => ({ key: pluginKey(item), plugin: toPlugin(item) })), [installed]);
  const catalogs = useMemo(
    () => plugins.flatMap(({ key, plugin }) => (plugin.catalogs?.length ? catalogRows(key, plugin) : [])),
    [plugins],
  );
  const [screen, setScreen] = useState<'home' | 'catalog' | 'category'>('home');
  const [categoryKey, setCategoryKey] = useState<string | null>(null);
  const [continueItems, setContinueItems] = useState<ContinueWatchingEntry[]>(() => loadContinueWatching());
  const [featuredIndex, setFeaturedIndex] = useState(0);
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<Record<string, { items: PluginItem[]; loading: boolean; error: string | null; exhausted: boolean }>>({});
  const [catalogBoot, setCatalogBoot] = useState(false);
  const bootToken = useRef(0);
  const [picked, setPicked] = useState<File | null>(null);
  const [showLink, setShowLink] = useState(queueMode);
  const [url, setUrl] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const visible = catalogs.filter((catalog) => (query.trim() ? catalog.supportsSearch : true));
  const shown = screen === 'home' ? [] : visible;
  const category = catalogs.find((catalog) => catalog.key === categoryKey) ?? null;
  const shownKey = shown.map((catalog) => catalog.key).join('\n');

  useEffect(() => {
    const refresh = () => {
      setInstalled(loadInstalledPlugins());
      setContinueItems(loadContinueWatching());
    };
    window.addEventListener(PARTY_PLUGINS_CHANGED_EVENT, refresh);
    window.addEventListener('focus', refresh);
    return () => {
      window.removeEventListener(PARTY_PLUGINS_CHANGED_EVENT, refresh);
      window.removeEventListener('focus', refresh);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setRows(Object.fromEntries(shown.map((catalog) => [catalog.key, { items: [], loading: true, error: null, exhausted: false }])));
    const timer = window.setTimeout(() => {
      for (const catalog of shown) {
        catalog
          .load({ query })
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
    // shown entra por shownKey para não refazer a busca a cada render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownKey, query]);

  useEffect(() => {
    if (!catalogBoot || screen !== 'catalog') return;
    const pending = shown.some((catalog) => {
      const row = rows[catalog.key];
      return !row || row.loading;
    });
    if (shown.length === 0) {
      setCatalogBoot(false);
      return;
    }
    if (pending) return;
    const token = bootToken.current;
    const timer = window.setTimeout(() => {
      if (bootToken.current === token) setCatalogBoot(false);
    }, 400);
    return () => window.clearTimeout(timer);
    // shown acompanha shownKey.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalogBoot, screen, shownKey, rows]);

  function openCatalog() {
    bootToken.current += 1;
    setCatalogBoot(true);
    setScreen('catalog');
    setRows((prev) => {
      const next = { ...prev };
      for (const catalog of visible) {
        next[catalog.key] = { items: [], loading: true, error: null, exhausted: false };
      }
      return next;
    });
  }

  const warning = picked ? formatWarning(picked.name) : null;
  const input = 'h-9 rounded-lg border border-line bg-surface-container px-3 text-body text-on-surface placeholder:text-subtle';
  const featuredItems = (shown[0] ? rows[shown[0].key]?.items ?? [] : []).slice(0, 8);
  const featured = featuredItems[Math.min(featuredIndex, Math.max(featuredItems.length - 1, 0))];
  const choiceCount = (queueMode ? 0 : 1) + 1 + (catalogs.length > 0 ? 1 : 0);

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden">
      <div className="flex flex-wrap items-center gap-3 px-6 pt-8 md:px-10">
        <button
          type="button"
          onClick={() => {
            if (screen === 'category') {
              setScreen('catalog');
              setCategoryKey(null);
              return;
            }
            if (screen === 'catalog') {
              bootToken.current += 1;
              setCatalogBoot(false);
              setScreen('home');
              return;
            }
            onBack();
          }}
          className="text-label text-on-surface-variant hover:text-on-surface"
        >
          {screen === 'category' ? '← Filmes' : screen === 'catalog' ? '← Nova sessão' : queueMode ? '← Fila' : '← Início'}
        </button>
        {screen !== 'category' && (
        <h1 className="text-title font-semibold text-on-surface">
          {screen === 'catalog' ? 'Filmes' : queueMode ? 'Adicionar à fila' : 'Nova sessão'}
        </h1>
        )}
        <div className="flex-1" />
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

      <div className="relative min-h-0 flex-1">
      <div data-catalog-scroll className="flex h-full flex-col overflow-auto px-6 pb-6 md:px-10">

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

      {screen === 'home' && (
        <div className="flex flex-1 items-center justify-center py-10">
          <div className={`grid w-full max-w-3xl grid-cols-1 gap-4 ${choiceCount > 2 ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
            {!queueMode && (
              <Choice icon="upload_file" label="Arquivo do computador" onClick={() => inputRef.current?.click()} />
            )}
            <Choice icon="link" label="Colar link" onClick={() => setShowLink((value) => !value)} />
            {catalogs.length > 0 && (
              <Choice icon="theaters" label="Filmes" onClick={openCatalog} />
            )}
          </div>
        </div>
      )}

      {screen === 'category' && category && (
        <CategoryGrid
          catalog={category}
          row={rows[category.key]}
          onOpenItem={onOpenItem}
          onMore={() => {
            const row = rows[category.key];
            if (!row || row.loading) return Promise.resolve();
            return category.load({ query, skip: row.items.length }).then((extra) => {
              setRows((prev) => {
                const current = prev[category.key];
                if (!current) return prev;
                return { ...prev, [category.key]: { ...current, items: [...current.items, ...extra], exhausted: extra.length === 0 } };
              });
            }).catch((reason: unknown) => {
              const message = reason instanceof Error ? reason.message : 'Falha ao carregar mais.';
              setRows((prev) => ({ ...prev, [category.key]: { ...(prev[category.key] ?? { items: [], loading: false, exhausted: false }), error: message } }));
              throw reason;
            });
          }}
        />
      )}

      {screen === 'catalog' && (
      <>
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

      {plugins.length === 0 && screen === 'catalog' && (
        <p className="mt-6 text-body text-on-surface-variant">Nenhum plugin instalado. Instale um nas configurações, ou use um arquivo ou link.</p>
      )}
      {query.trim() && visible.length === 0 && plugins.length > 0 && (
        <p className="mt-6 text-body text-on-surface-variant">Nenhum catálogo instalado aceita busca. Tente outro termo ou escolha um catálogo sem filtro.</p>
      )}
      {!query.trim() && featured && shown[0] && (
        <FeaturedSlide
          item={featured}
          count={featuredItems.length}
          index={Math.min(featuredIndex, featuredItems.length - 1)}
          onPick={(index) => setFeaturedIndex(index)}
          onOpen={() => onOpenItem(shown[0].plugin, featured)}
        />
      )}
      {!query.trim() && continueItems.length > 0 && (
        <section className="mt-6">
          <h2 className="text-callout font-semibold text-on-surface">Continuar assistindo</h2>
          <PosterRail label="Continuar assistindo" count={continueItems.length}>
            {continueItems.map((entry) => {
              const plugin = plugins.find(({ plugin: candidate }) => candidate.id === entry.pluginId)?.plugin;
              if (!plugin) return null;
              return (
                <li key={`${entry.pluginId}:${entry.item.id}`} className="w-64 shrink-0">
                  <button type="button" onClick={() => onOpenItem(plugin, entry.item)} className="block w-full text-left">
                    <span className="relative block overflow-hidden rounded-xl">
                      {entry.item.poster || entry.item.background ? (
                        <img src={entry.item.background || posterThumb(entry.item.poster)} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" className="aspect-video w-full object-cover" />
                      ) : (
                        <span className="block aspect-video bg-surface-container" />
                      )}
                      <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black to-transparent px-3 pb-2 pt-8">
                        <span className="line-clamp-2 block text-label font-semibold text-white">{entry.label}</span>
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </PosterRail>
        </section>
      )}
      {shown.map((catalog) => {
        const row = rows[catalog.key];
        return (
          <section key={catalog.key} className="mt-6" style={OFFSCREEN_SECTION}>
            <div className="flex items-center gap-3">
              <h2 className="min-w-0 flex-1 truncate text-callout font-semibold text-on-surface">
                {query ? `Resultados em ${catalog.title}` : catalog.title}
              </h2>
              <button
                type="button"
                aria-label={`Abrir ${catalog.name}`}
                onClick={() => {
                  setCategoryKey(catalog.key);
                  setScreen('category');
                }}
                className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-surface-container text-on-surface hover:bg-surface-container-high"
              >
                <Icon name="chevron_right" size={18} />
              </button>
            </div>
            {row?.error && <p role="alert" className="mt-2 text-label text-red-200">{row.error}</p>}
            {row?.loading && <p className="mt-3 text-label text-on-surface-variant">Buscando…</p>}
            {row && !row.loading && !row.error && row.items.length === 0 && (
              <p className="mt-3 text-label text-on-surface-variant">Nada encontrado.</p>
            )}
            <PosterRail label={catalog.name} count={Math.min(row?.items.length ?? 0, RAIL_LIMIT)}>
              {row?.items.slice(0, RAIL_LIMIT).map((item) => (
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
            </PosterRail>
          </section>
        );
      })}
      </>
      )}
      </div>
      {catalogBoot && screen === 'catalog' && (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/75 px-6">
          <div role="status" aria-live="polite" className="flex max-w-sm flex-col items-center gap-4 rounded-2xl border border-line bg-surface/95 px-6 py-5 text-center shadow-modal">
            <Icon name="sync" size={28} className="animate-spin text-on-surface" />
            <p className="text-body text-on-surface">Carregando filmes…</p>
          </div>
        </div>
      )}
      </div>
    </div>
  );
}

function PosterRail({ label, count, children }: { label: string; count: number; children: ReactNode }) {
  const scroller = useRef<HTMLUListElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });

  useEffect(() => {
    const node = scroller.current;
    if (!node) return;
    const measure = () => {
      const max = node.scrollWidth - node.clientWidth;
      const left = node.scrollLeft > 4;
      const right = max - node.scrollLeft > 4;
      setEdges((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    node.addEventListener('scroll', measure, { passive: true });
    return () => {
      observer.disconnect();
      node.removeEventListener('scroll', measure);
    };
  }, [count]);

  function move(direction: -1 | 1) {
    const node = scroller.current;
    if (!node) return;
    node.scrollBy({ left: direction * Math.max(node.clientWidth * 0.85, 160), behavior: 'smooth' });
  }

  const button = 'absolute top-1/2 z-10 grid h-11 w-11 -translate-y-1/2 place-items-center rounded-full bg-black/75 text-white shadow-modal hover:bg-black';
  return (
    <div className="relative mt-3">
      <ul ref={scroller} className="flex gap-3 overflow-x-auto scroll-smooth pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {children}
      </ul>
      {edges.left && (
        <button type="button" aria-label={`Anterior em ${label}`} onClick={() => move(-1)} className={`${button} left-1`}>
          <Icon name="chevron_left" size={22} />
        </button>
      )}
      {edges.right && (
        <button type="button" aria-label={`Próximo em ${label}`} onClick={() => move(1)} className={`${button} right-1`}>
          <Icon name="chevron_right" size={22} />
        </button>
      )}
    </div>
  );
}

function Choice({ icon, label, onClick }: { icon: string; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex flex-col items-center gap-3 rounded-2xl border border-line bg-surface-container px-4 py-8 text-on-surface transition-colors hover:bg-surface-container-high"
    >
      <span className="grid h-14 w-14 place-items-center rounded-full bg-surface-container-highest">
        <Icon name={icon} size={26} />
      </span>
      <span className="text-body font-semibold">{label}</span>
    </button>
  );
}

function FeaturedSlide({ item, count, index, onPick, onOpen }: { item: PluginItem; count: number; index: number; onPick: (index: number) => void; onOpen: () => void }) {
  const image = item.background || item.poster;
  return (
    <section className="relative mt-5 overflow-hidden rounded-2xl">
      {image ? <img src={image} alt="" decoding="async" referrerPolicy="no-referrer" className="aspect-[2.2/1] max-h-[420px] w-full object-cover" /> : <div className="aspect-[2.2/1] max-h-[420px] bg-surface-container" />}
      <div className="absolute inset-0 bg-gradient-to-r from-black via-black/70 to-transparent" />
      <div className="absolute inset-0 flex flex-col justify-end p-6 md:justify-center md:p-10">
        <h2 className="max-w-xl text-hero font-bold text-white">{item.title}</h2>
        <p className="mt-3 flex flex-wrap gap-x-3 text-label font-semibold text-white/85">
          {item.year ? <span>{item.year}</span> : null}
          {isSeriesType(item.stremio?.type) ? <span>Série</span> : item.stremio?.type === 'movie' ? <span>Filme</span> : null}
          {item.genres?.length ? <span>{item.genres.slice(0, 3).join(' · ')}</span> : null}
        </p>
        {item.description ? <p className="mt-3 max-w-xl line-clamp-3 text-label leading-relaxed text-white/75">{item.description}</p> : null}
        <button type="button" onClick={onOpen} className="mt-5 w-fit rounded-full bg-white px-5 py-2.5 text-body font-bold text-black">
          Ver detalhes
        </button>
        {count > 1 && (
          <div className="mt-4 flex gap-1.5">
            {Array.from({ length: count }, (_, dot) => (
              <button
                key={dot}
                type="button"
                aria-label={`Destaque ${dot + 1}`}
                aria-pressed={dot === index}
                onClick={() => onPick(dot)}
                className={`h-1.5 rounded-full ${dot === index ? 'w-6 bg-white' : 'w-1.5 bg-white/45'}`}
              />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

function CategoryGrid({ catalog, row, onOpenItem, onMore }: {
  catalog: CatalogRow;
  row: { items: PluginItem[]; loading: boolean; error: string | null; exhausted: boolean } | undefined;
  onOpenItem: (plugin: PartyPlugin, item: PluginItem) => void;
  onMore: () => Promise<unknown>;
}) {
  const sentinel = useRef<HTMLDivElement>(null);
  const onMoreRef = useRef(onMore);
  const busy = useRef(false);
  const [pass, setPass] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  onMoreRef.current = onMore;
  const canMore = Boolean(catalog.supportsSkip && row && !row.loading && !row.error && !row.exhausted && row.items.length > 0);

  useEffect(() => {
    const node = sentinel.current;
    if (!node || !canMore) return;
    const root = node.closest('[data-catalog-scroll]');
    const observer = new IntersectionObserver((entries) => {
      if (busy.current || !entries.some((entry) => entry.isIntersecting)) return;
      busy.current = true;
      setLoadingMore(true);
      void Promise.resolve(onMoreRef.current()).then(() => {
        setPass((value) => value + 1);
      }).finally(() => {
        busy.current = false;
        setLoadingMore(false);
      });
    }, { root: root instanceof Element ? root : null, rootMargin: '160px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [canMore, row?.items.length, pass]);

  return (
    <section className="mt-6">
      <h1 className="text-hero font-bold text-on-surface">{catalog.name}</h1>
      {catalog.plugin.name !== catalog.name && (
        <p className="mt-1 text-body text-on-surface-variant">{catalog.plugin.name}</p>
      )}
      {row?.error && <p role="alert" className="mt-4 text-label text-red-200">{row.error}</p>}
      {row?.loading && <p className="mt-4 text-label text-on-surface-variant">Buscando…</p>}
      {row && !row.loading && !row.error && row.items.length === 0 && (
        <p className="mt-4 text-label text-on-surface-variant">Nada encontrado.</p>
      )}
      <ul className="mt-5 grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-x-3 gap-y-5">
        {row?.items.map((item) => (
          <li key={`${catalog.key}:${item.id}`} style={OFFSCREEN_TILE}>
            <button
              type="button"
              onClick={() => onOpenItem(catalog.plugin, item)}
              className="block w-full text-left"
              title={item.title}
            >
              <span className="block aspect-[2/3] overflow-hidden rounded-lg bg-surface-container">
                {item.poster ? (
                  <img src={posterThumb(item.poster)} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" className="h-full w-full object-cover" />
                ) : null}
              </span>
              <span className="mt-2 block truncate text-label font-semibold text-on-surface">{item.title}</span>
              {item.year ? <span className="block text-caption text-on-surface-variant">{item.year}</span> : null}
            </button>
          </li>
        ))}
      </ul>
      {canMore && <div ref={sentinel} className="h-px" />}
      {loadingMore && <p className="mt-4 text-label text-on-surface-variant">Buscando…</p>}
    </section>
  );
}

function catalogRows(key: string, plugin: PartyPlugin): CatalogRow[] {
  if (plugin.catalogs?.length) {
    return plugin.catalogs.map((catalog) => ({
      key: `${key}/${catalog.key}`,
      name: catalog.name,
      title: `${catalog.name} · ${plugin.name}`,
      plugin,
      supportsSearch: catalog.supportsSearch,
      supportsSkip: catalog.supportsSkip,
      load: (input) => catalog.load(input),
    }));
  }
  return [{
    key,
    name: plugin.name,
    title: plugin.name,
    plugin,
    supportsSearch: true,
    supportsSkip: false,
    load: (input) => plugin.search(input?.query ?? ''),
  }];
}
