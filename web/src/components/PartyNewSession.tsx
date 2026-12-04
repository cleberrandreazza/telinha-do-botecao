import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { CONTINUE_WATCHING_EVENT, loadContinueWatching, type ContinueWatchingEntry } from '../lib/party/continueWatching';
import { formatWarning } from '../lib/party/partyFormats';
import type { PartyStartOptions } from '../lib/party/partyTypes';
import { loadInstalledPlugins, PARTY_PLUGINS_CHANGED_EVENT, pluginKey, toPlugin, type PartyCatalogQuery, type PartyPlugin, type PluginItem } from '../lib/party/plugins';
import { isSeriesType } from '../lib/party/titleShape';
import { posterThumb } from '../lib/party/posterThumb';
import { isTrendingMoviesName, isTrendingSeriesName, trendingHero, withoutHeroItems } from '../lib/party/trendingHero';
import { useEnterAnimation, type EnterDirection } from '../lib/motion';
import PartyHeader from './PartyHeader';
import Button from './ui/Button';
import Icon from './ui/Icon';
import IconButton from './ui/IconButton';

interface PartyNewSessionProps {
  onBack: () => void;
  onPickFile: (file: File, options?: PartyStartOptions) => void;
  onPickUrl: (url: string, options?: PartyStartOptions) => void;
  /** Vários links: o primeiro abre a sessão, os outros entram na fila da sala, na ordem. */
  onPickUrls?: (urls: string[], position?: 'next' | 'end') => void;
  onOpenItem: (plugin: PartyPlugin, item: PluginItem, options?: PartyStartOptions) => void;
  /** Abre Configurações > Watch party (plugins). */
  onOpenSettings?: () => void;
  error?: string | null;
  queueMode?: boolean;
  /** Reabre direto na lista de filmes, depois de sair da ficha. */
  initialScreen?: 'home' | 'catalog';
  /** A ficha cobriu a lista. O scroll fica guardado para a volta. */
  suspended?: boolean;
}

const ACCEPT = 'video/*,.mkv,.mp4,.webm,.mov,.m4v';
/** Títulos por fileira na lista. O catálogo inteiro abre no botão da fileira. */
const RAIL_LIMIT = 30;
/** Fileira e item fora da tela não são desenhados (o navegador reserva só o espaço). */
/** Profundidade de cada tela: ir mais fundo entra pela direita, voltar entra pela esquerda. */
const SCREEN_DEPTH = { home: 0, catalog: 1, category: 2, search: 2 } as const;

const OFFSCREEN_SECTION = { contentVisibility: 'auto', containIntrinsicSize: 'auto 300px' } as const;
const OFFSCREEN_TILE = { contentVisibility: 'auto', containIntrinsicSize: 'auto 280px' } as const;

export function Poster({ item, className = '' }: { item: PluginItem; className?: string }) {
  const [broken, setBroken] = useState(false);
  const [loaded, setLoaded] = useState(false);
  return (
    <div className={`relative overflow-hidden rounded-xl bg-surface-container ${className}`}>
      {item.poster && !broken && (
        <img
          src={posterThumb(item.poster)}
          alt=""
          loading="lazy"
          decoding="async"
          width={144}
          height={216}
          referrerPolicy="no-referrer"
          onLoad={() => setLoaded(true)}
          onError={() => setBroken(true)}
          className={`absolute inset-0 h-full w-full object-cover transition-[opacity,transform] duration-500 ease-out group-hover:scale-105 ${loaded ? 'opacity-100' : 'opacity-0'}`}
        />
      )}
    </div>
  );
}

interface CatalogRow {
  key: string;
  /** Nome do catálogo, sem o addon. */
  name: string;
  title: string;
  kind: 'movie' | 'series' | 'other';
  plugin: PartyPlugin;
  supportsSearch: boolean;
  supportsSkip: boolean;
  genres: string[];
  load: (input?: PartyCatalogQuery) => Promise<PluginItem[]>;
}

/** Nova sessão: arquivo, link ou catálogo dos plugins que a pessoa instalou. */
export default function PartyNewSession({ onBack, onPickFile, onPickUrl, onPickUrls, onOpenItem, onOpenSettings, error = null, queueMode = false, initialScreen = 'home', suspended = false }: PartyNewSessionProps) {
  const [installed, setInstalled] = useState(() => loadInstalledPlugins());
  const plugins = useMemo(() => installed.map((item) => ({ key: pluginKey(item), plugin: toPlugin(item) })), [installed]);
  const catalogs = useMemo(
    () => plugins.flatMap(({ key, plugin }) => (plugin.catalogs?.length ? catalogRows(key, plugin) : [])),
    [plugins],
  );
  const [screen, setScreen] = useState<'home' | 'catalog' | 'category' | 'search'>(initialScreen);
  const [categoryKey, setCategoryKey] = useState<string | null>(null);
  const [continueItems, setContinueItems] = useState<ContinueWatchingEntry[]>(() => loadContinueWatching());
  const [featuredIndex, setFeaturedIndex] = useState(0);
  const [query, setQuery] = useState('');
  const [searchKind, setSearchKind] = useState<'movie' | 'series'>('movie');
  const [searchCatalogKey, setSearchCatalogKey] = useState<string | null>(null);
  const [searchGenre, setSearchGenre] = useState('');
  const [rows, setRows] = useState<Record<string, { items: PluginItem[]; loading: boolean; error: string | null; exhausted: boolean }>>({});
  const [catalogBoot, setCatalogBoot] = useState(false);
  const bootToken = useRef(0);
  const [picked, setPicked] = useState<File | null>(null);
  const [choice, setChoice] = useState<'file' | 'link' | null>(null);
  const [links, setLinks] = useState<string[]>([]);
  const [url, setUrl] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const catalogScroll = useRef<HTMLDivElement>(null);
  const screenRoot = useRef<HTMLDivElement>(null);
  const lastDepth = useRef<number | null>(null);
  const wasSuspended = useRef(suspended);
  useEnterAnimation(screenRoot, [screen, suspended], !suspended, (): EnterDirection => {
    const depth = SCREEN_DEPTH[screen];
    const back = (wasSuspended.current && !suspended) || (lastDepth.current !== null && depth < lastDepth.current);
    lastDepth.current = depth;
    wasSuspended.current = suspended;
    return back ? 'back' : 'forward';
  });
  const savedScroll = useRef(0);
  const movieCatalogs = catalogs.filter((catalog) => catalog.kind === 'movie');
  const seriesCatalogs = catalogs.filter((catalog) => catalog.kind === 'series');
  const otherCatalogs = catalogs.filter((catalog) => catalog.kind === 'other');
  const searchPool = [...(searchKind === 'series' ? seriesCatalogs : movieCatalogs), ...otherCatalogs];
  const searchCatalog = searchPool.find((catalog) => catalog.key === searchCatalogKey) ?? searchPool[0] ?? null;
  const visible = screen === 'search' ? (searchCatalog ? [searchCatalog] : []) : catalogs;
  const shown = screen === 'home' ? [] : visible;
  const category = catalogs.find((catalog) => catalog.key === categoryKey) ?? null;
  const shownKey = shown.map((catalog) => catalog.key).join('\n');

  useEffect(() => {
    const refresh = () => {
      setInstalled(loadInstalledPlugins());
      setContinueItems(loadContinueWatching());
    };
    window.addEventListener(PARTY_PLUGINS_CHANGED_EVENT, refresh);
    window.addEventListener(CONTINUE_WATCHING_EVENT, refresh);
    window.addEventListener('focus', refresh);
    return () => {
      window.removeEventListener(PARTY_PLUGINS_CHANGED_EVENT, refresh);
      window.removeEventListener(CONTINUE_WATCHING_EVENT, refresh);
      window.removeEventListener('focus', refresh);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setRows(Object.fromEntries(shown.map((catalog) => [catalog.key, { items: [], loading: true, error: null, exhausted: false }])));
    const timer = window.setTimeout(() => {
      for (const catalog of shown) {
        catalog
          .load({
            ...(screen === 'search' && query.trim() ? { query } : {}),
            ...(screen === 'search' && searchGenre ? { genre: searchGenre } : {}),
          })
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
  }, [shownKey, query, searchGenre, screen]);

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

  const urlValid = /^https?:\/\/\S+/i.test(url.trim());
  const allLinks = urlValid && !links.includes(url.trim()) ? [...links, url.trim()] : links;
  const ready = (choice === 'file' && Boolean(picked)) || (choice === 'link' && allLinks.length > 0);

  function addLink() {
    if (!urlValid) return;
    const next = url.trim();
    setLinks((prev) => (prev.includes(next) ? prev : [...prev, next]));
    setUrl('');
  }

  function moveLink(index: number, delta: number) {
    setLinks((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      [next[index], next[target]] = [next[target]!, next[index]!];
      return next;
    });
  }

  function confirmChoice() {
    if (!ready) return;
    if (choice === 'file' && picked) onPickFile(picked);
    else if (choice === 'link') {
      if (onPickUrls) onPickUrls(allLinks);
      else if (allLinks[0]) onPickUrl(allLinks[0]);
    }
  }

  function openCatalogItem(plugin: PartyPlugin, item: PluginItem) {
    savedScroll.current = catalogScroll.current?.scrollTop ?? 0;
    onOpenItem(plugin, item);
  }

  useLayoutEffect(() => {
    if (suspended) return undefined;
    const node = catalogScroll.current;
    if (!node) return undefined;
    const top = savedScroll.current;
    node.scrollTop = top;
    const frame = requestAnimationFrame(() => {
      if (catalogScroll.current) catalogScroll.current.scrollTop = top;
    });
    return () => cancelAnimationFrame(frame);
  }, [suspended]);

  const warning = picked ? formatWarning(picked.name) : null;
  const trendingMovies = catalogs.find((catalog) => catalog.kind === 'movie' && isTrendingMoviesName(catalog.name)) ?? null;
  const trendingSeries = catalogs.find((catalog) => catalog.kind === 'series' && isTrendingSeriesName(catalog.name)) ?? null;
  const featuredPicks = useMemo(() => {
    const movies = trendingMovies ? rows[trendingMovies.key]?.items ?? [] : [];
    const series = trendingSeries ? rows[trendingSeries.key]?.items ?? [] : [];
    return trendingHero(movies, series).flatMap((entry) => {
      const catalog = entry.lane === 'movie' ? trendingMovies : trendingSeries;
      return catalog ? [{ catalog, item: entry.item }] : [];
    });
  }, [rows, trendingMovies, trendingSeries]);
  const featured = featuredPicks[Math.min(featuredIndex, Math.max(featuredPicks.length - 1, 0))];


  function homeRailItems(catalog: CatalogRow, items: PluginItem[]): PluginItem[] {
    if (catalog.key !== trendingMovies?.key && catalog.key !== trendingSeries?.key) return items;
    const hidden = new Set(featuredPicks.filter((pick) => pick.catalog.key === catalog.key).map((pick) => pick.item.id));
    return withoutHeroItems(items, hidden);
  }

  return (
    <div ref={screenRoot} className="relative flex h-full w-full flex-col overflow-hidden">
      <div className="px-6 pt-8 md:px-10">
        <PartyHeader
          backTo={screen === 'category' || screen === 'search' ? 'Filmes' : screen === 'catalog' ? 'Nova sessão' : queueMode ? 'Fila' : 'Watch party'}
          trail={screen === 'category' || screen === 'search'
            ? ['Watch party', queueMode ? 'Adicionar conteúdo' : 'Nova sessão', 'Filmes']
            : screen === 'catalog' ? ['Watch party', queueMode ? 'Adicionar conteúdo' : 'Nova sessão'] : ['Watch party']}
          title={screen === 'category' ? (category?.name ?? 'Catálogo') : screen === 'search' ? 'Buscar' : screen === 'catalog' ? 'Filmes' : queueMode ? 'Adicionar conteúdo' : 'Nova sessão'}
          onBack={() => {
            if (screen === 'search') {
              setQuery('');
              setScreen('catalog');
              return;
            }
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
        >
        {screen === 'catalog' && catalogs.length > 0 && (
          <button
            type="button"
            aria-label="Buscar"
            onClick={() => {
              setQuery('');
              setScreen('search');
            }}
            className="grid h-11 w-11 place-items-center rounded-full bg-surface-container-high text-on-surface hover:bg-surface-container-highest"
          >
            <Icon name="search" size={20} />
          </button>
        )}
        {!queueMode && <input
          ref={inputRef}
          type="file"
          accept={ACCEPT}
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) {
              setPicked(file);
              setChoice('file');
            }
            event.target.value = '';
          }}
        />}
        </PartyHeader>
      </div>

      <div className="relative min-h-0 flex-1">
      <div ref={catalogScroll} data-catalog-scroll className="flex h-full flex-col overflow-auto px-6 pb-6 md:px-10">

      {screen !== 'home' && error && (
        <p role="alert" className="mt-3 rounded-lg border border-red-400/40 bg-red-950/50 px-3 py-2 text-label text-red-200">
          {error}
        </p>
      )}

      {screen === 'home' && (
        <div className="flex flex-1 items-center justify-center py-10">
          <form
            className="flex w-full max-w-3xl flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              confirmChoice();
            }}
          >
            <div role="radiogroup" aria-label="De onde vem o vídeo" className={`grid w-full grid-cols-1 gap-4 ${queueMode ? 'sm:grid-cols-2' : 'sm:grid-cols-3'}`}>
              {!queueMode && <Choice
                icon="upload_file"
                label="Arquivo do computador"
                selected={choice === 'file'}
                onClick={() => {
                  setChoice('file');
                  inputRef.current?.click();
                }}
              />}
              <Choice
                icon="link"
                label="Colar link"
                selected={choice === 'link'}
                onClick={() => setChoice('link')}
              />
              <Choice
                icon="theaters"
                label="Filmes"
                selected={false}
                onClick={() => {
                  if (catalogs.length > 0) openCatalog();
                  else onOpenSettings?.();
                }}
              />
            </div>
            {choice === 'file' && picked && (
              <div className="flex animate-fade-in items-start gap-3 rounded-xl border border-line bg-surface-container p-4">
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-surface-container-highest">
                  <Icon name="upload_file" size={18} />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-body font-semibold text-on-surface" title={picked.name}>{picked.name}</p>
                  <p className="mt-1 text-caption text-subtle">
                    O arquivo fica no seu computador e é repartido entre quem entrar, então o seu upload não cresce com o tamanho da sala.
                  </p>
                  {warning && (
                    <p role="status" className="mt-2 rounded-lg border border-amber-400/40 bg-amber-950/60 px-3 py-2 text-label text-amber-100">
                      {warning}
                    </p>
                  )}
                </div>
                <IconButton icon="edit" label="Trocar arquivo" size="sm" onClick={() => inputRef.current?.click()} />
                <IconButton icon="close" label="Remover arquivo" size="sm" onClick={() => { setPicked(null); setChoice(null); }} />
              </div>
            )}
            {choice === 'link' && (
              <div className="flex animate-fade-in gap-2">
                <input
                  autoFocus
                  value={url}
                  onChange={(event) => setUrl(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && urlValid) {
                      event.preventDefault();
                      addLink();
                    }
                  }}
                  placeholder={queueMode ? 'https://youtu.be/… ou link direto de vídeo' : 'https://…/filme.mp4 (link direto de MP4 ou WebM)'}
                  aria-label="Link direto do vídeo"
                  className="h-10 min-w-0 flex-1 rounded-xl border border-line bg-surface-container px-4 text-body text-on-surface placeholder:text-subtle"
                />
                <Button variant="secondary" icon="add" disabled={!urlValid} onClick={addLink}>Adicionar</Button>
              </div>
            )}
            {choice === 'link' && links.length > 0 && (
              <div className="animate-fade-in rounded-2xl border border-line bg-surface-container p-3">
                <p className="px-1 pb-2 text-label font-semibold text-on-surface">
                  Ordem da sessão <span className="font-normal text-subtle">{queueMode ? '· entram na fila da sala, nesta ordem' : '· o primeiro abre a sessão, os outros entram na fila da sala'}</span>
                </p>
                <ol className="flex flex-col gap-1.5">
                  {links.map((link, index) => (
                    <li key={link} className="flex items-center gap-2 rounded-xl bg-surface px-3 py-2">
                      <span className={`grid h-6 w-6 shrink-0 place-items-center rounded-full text-caption font-bold ${index === 0 && !queueMode ? 'bg-primary-container text-on-primary' : 'bg-surface-container-highest text-on-surface-variant'}`}>{index + 1}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-label font-semibold text-on-surface">{linkFileName(link)}</span>
                        <span className="block truncate text-caption text-subtle">{index === 0 && !queueMode ? 'Toca primeiro' : 'Na fila'} · {link}</span>
                      </span>
                      <IconButton icon="expand_less" label="Subir" size="sm" disabled={index === 0} onClick={() => moveLink(index, -1)} />
                      <IconButton icon="expand_more" label="Descer" size="sm" disabled={index === links.length - 1} onClick={() => moveLink(index, 1)} />
                      <IconButton
                        icon="edit"
                        label="Editar link"
                        size="sm"
                        onClick={() => {
                          setUrl(link);
                          setLinks((prev) => prev.filter((item) => item !== link));
                        }}
                      />
                      <IconButton icon="close" label="Remover link" size="sm" onClick={() => setLinks((prev) => prev.filter((item) => item !== link))} />
                    </li>
                  ))}
                </ol>
              </div>
            )}
            {error && (
              <p role="alert" className="rounded-lg border border-red-400/40 bg-red-950/50 px-3 py-2 text-label text-red-200">
                {error}
              </p>
            )}
            <div className="flex items-center justify-end gap-3">
              {!ready && <span className="text-label text-subtle">{choice === 'link' ? 'Cole o link para continuar' : choice === 'file' ? 'Escolha o arquivo para continuar' : 'Escolha de onde vem o vídeo'}</span>}
              {queueMode && choice === 'link' && (
                <Button variant="secondary" size="lg" icon="skip_next" disabled={!ready} onClick={() => onPickUrls?.(allLinks, 'next')}>Tocar em seguida</Button>
              )}
              <Button type="submit" variant="primary" size="lg" icon={queueMode ? 'add' : 'check'} disabled={!ready}>{queueMode ? 'Adicionar à fila' : 'Confirmar'}</Button>
            </div>
          </form>
        </div>
      )}

      {screen === 'category' && category && (
        <CategoryGrid
          catalog={category}
          row={rows[category.key]}
          onOpenItem={openCatalogItem}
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

      {(screen === 'catalog' || screen === 'search') && (
      <>
      {screen === 'search' && (
        <form className="mt-5" onSubmit={(event) => event.preventDefault()}>
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={searchKind === 'series' ? 'Buscar séries' : 'Buscar filmes'}
            aria-label="Buscar"
            autoFocus
            className="h-11 w-full rounded-full border border-line bg-surface-container px-4 text-body text-on-surface placeholder:text-subtle"
          />
        </form>
      )}
      {screen === 'search' && catalogs.length > 0 && (
        <div className="mt-4 flex flex-col gap-2">
          <p className="text-label font-semibold text-on-surface-variant">Categorias</p>
          {movieCatalogs.length > 0 && seriesCatalogs.length > 0 && (
            <div className="flex gap-2">
              <CategoryChip pressed={searchKind === 'movie'} onClick={() => { setSearchKind('movie'); setSearchCatalogKey(null); setSearchGenre(''); }}>Filmes</CategoryChip>
              <CategoryChip pressed={searchKind === 'series'} onClick={() => { setSearchKind('series'); setSearchCatalogKey(null); setSearchGenre(''); }}>Séries</CategoryChip>
            </div>
          )}
          <div className="flex gap-2 overflow-x-auto pb-1">
            {searchPool.map((catalog) => (
              <CategoryChip
                key={catalog.key}
                pressed={catalog.key === searchCatalog?.key}
                onClick={() => { setSearchCatalogKey(catalog.key); setSearchGenre(''); }}
              >
                {catalog.name}
              </CategoryChip>
            ))}
          </div>
          {searchCatalog && searchCatalog.genres.length > 0 && (
            <div className="flex gap-2 overflow-x-auto pb-1">
              <CategoryChip pressed={!searchGenre} onClick={() => setSearchGenre('')}>Todos</CategoryChip>
              {searchCatalog.genres.map((genre) => (
                <CategoryChip key={genre} pressed={searchGenre === genre} onClick={() => setSearchGenre(searchGenre === genre ? '' : genre)}>
                  {genre}
                </CategoryChip>
              ))}
            </div>
          )}
        </div>
      )}

      {plugins.length === 0 && (
        <p className="mt-6 text-body text-on-surface-variant">Nenhum plugin instalado. Instale um nas configurações, ou use um arquivo ou link.</p>
      )}
      {screen === 'search' && query.trim() && visible.length === 0 && plugins.length > 0 && (
        <p className="mt-6 text-body text-on-surface-variant">Nenhum catálogo instalado aceita busca. Tente outro termo ou escolha um catálogo sem filtro.</p>
      )}
      {screen === 'catalog' && featured && (
        <FeaturedCarousel
          items={featuredPicks.map((pick) => pick.item)}
          index={Math.min(featuredIndex, featuredPicks.length - 1)}
          onPick={(index) => setFeaturedIndex(index)}
          onOpen={() => openCatalogItem(featured.catalog.plugin, featured.item)}
        />
      )}
      {screen === 'catalog' && !featured && catalogBoot && (trendingMovies || trendingSeries) && (
        <div aria-hidden className="relative -mx-6 mt-4 aspect-[2.2/1] max-h-[460px] min-h-64 shrink-0 animate-pulse bg-surface-container md:-mx-10" />
      )}
      {screen === 'catalog' && continueItems.length > 0 && (
        <section className="mt-6">
          <h2 className="text-callout font-semibold text-on-surface">Continuar assistindo</h2>
          <PosterRail label="Continuar assistindo" count={continueItems.length}>
            {continueItems.map((entry, index) => {
              const plugin = plugins.find(({ plugin: candidate }) => candidate.id === entry.pluginId)?.plugin;
              if (!plugin) return null;
              return (
                <PosterTile key={`${entry.pluginId}:${entry.item.id}`} item={entry.item} index={index} className="w-36 shrink-0" onOpen={() => openCatalogItem(plugin, entry.item)} />
              );
            })}
          </PosterRail>
        </section>
      )}
      {screen === 'search' && searchCatalog && (
        <ul className="mt-5 grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-x-3 gap-y-5">
          {(rows[searchCatalog.key]?.items ?? []).map((item, index) => (
            <PosterTile key={`${searchCatalog.key}:${item.id}`} item={item} index={index} onOpen={() => openCatalogItem(searchCatalog.plugin, item)} />
          ))}
          {rows[searchCatalog.key]?.loading && <PosterSkeletons count={12} />}
        </ul>
      )}
      {screen === 'search' && searchCatalog && rows[searchCatalog.key] && !rows[searchCatalog.key]?.loading && !rows[searchCatalog.key]?.error && rows[searchCatalog.key]?.items.length === 0 && (
        <p className="mt-3 text-label text-on-surface-variant">Nada encontrado.</p>
      )}
      {screen === 'search' && searchCatalog && rows[searchCatalog.key]?.error && (
        <p role="alert" className="mt-3 text-label text-red-200">{rows[searchCatalog.key]?.error}</p>
      )}
      {screen === 'catalog' && shown.map((catalog) => {
        const row = rows[catalog.key];
        const railItems = homeRailItems(catalog, row?.items ?? []);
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
            {row && !row.loading && !row.error && row.items.length === 0 && (
              <p className="mt-3 text-label text-on-surface-variant">Nada encontrado.</p>
            )}
            <PosterRail label={catalog.name} count={row?.loading ? 0 : Math.min(railItems.length, RAIL_LIMIT)}>
              {row?.loading
                ? <PosterSkeletons count={10} className="w-36 shrink-0" />
                : railItems.slice(0, RAIL_LIMIT).map((item, index) => (
                  <PosterTile key={`${catalog.key}:${item.id}`} item={item} index={index} className="w-36 shrink-0" onOpen={() => openCatalogItem(catalog.plugin, item)} />
                ))}
            </PosterRail>
          </section>
        );
      })}
      </>
      )}
      </div>
      {catalogBoot && screen === 'catalog' && <span role="status" className="sr-only">Carregando filmes…</span>}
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

  const button = 'absolute top-[42%] z-10 grid h-11 w-11 -translate-y-1/2 place-items-center rounded-full bg-black/75 text-white shadow-modal transition-[opacity,transform] duration-200 hover:scale-105 hover:bg-black animate-fade-in';
  const fade = 'pointer-events-none absolute inset-y-0 z-[5] w-16 transition-opacity duration-300';
  // A faixa vai de ponta a ponta da tela (sem cortar pôster na margem) e tem folga em cima e
  // embaixo para o pôster subir no hover sem ser recortado pela rolagem.
  return (
    <div className="relative -mx-6 mt-1 md:-mx-10">
      <ul ref={scroller} className="flex scroll-px-6 gap-3 overflow-x-auto scroll-smooth px-6 pb-3 pt-3 md:scroll-px-10 md:px-10 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {children}
      </ul>
      <div aria-hidden className={`${fade} left-0 bg-gradient-to-r from-background to-transparent ${edges.left ? 'opacity-100' : 'opacity-0'}`} />
      <div aria-hidden className={`${fade} right-0 bg-gradient-to-l from-background to-transparent ${edges.right ? 'opacity-100' : 'opacity-0'}`} />
      {edges.left && (
        <button type="button" aria-label={`Anterior em ${label}`} onClick={() => move(-1)} className={`${button} left-3`}>
          <Icon name="chevron_left" size={22} />
        </button>
      )}
      {edges.right && (
        <button type="button" aria-label={`Próximo em ${label}`} onClick={() => move(1)} className={`${button} right-3`}>
          <Icon name="chevron_right" size={22} />
        </button>
      )}
    </div>
  );
}

/** Nome do arquivo no fim do link, como `filme-1080p.mp4`. */
function linkFileName(url: string): string {
  try {
    const last = new URL(url).pathname.split('/').filter(Boolean).pop() ?? '';
    return decodeURIComponent(last) || new URL(url).hostname;
  } catch {
    return url;
  }
}

function Choice({ icon, label, hint, selected = false, onClick }: { icon: string; label: string; hint?: string; selected?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onClick}
      className={`flex min-w-0 flex-col items-center gap-3 rounded-2xl border px-4 py-8 text-on-surface transition-colors duration-quick ${
        selected ? 'border-primary bg-primary/10' : 'border-line bg-surface-container hover:bg-surface-container-high'
      }`}
    >
      <span className={`grid h-14 w-14 place-items-center rounded-full ${selected ? 'bg-primary-container text-on-primary' : 'bg-surface-container-highest'}`}>
        <Icon name={icon} size={26} />
      </span>
      <span className="text-body font-semibold">{label}</span>
      {hint && <span className="line-clamp-2 w-full text-center text-caption text-on-surface-variant [overflow-wrap:anywhere]" title={hint}>{hint}</span>}
    </button>
  );
}

/** Pôster clicável das faixas e grades: entra em sequência, sobe no hover e mostra o foco. */
function PosterTile({ item, index = 0, className = '', style, onOpen }: { item: PluginItem; index?: number; className?: string; style?: CSSProperties; onOpen: () => void }) {
  return (
    <li className={`animate-rise-in ${className}`} style={{ ...style, animationDelay: `${Math.min(index % 24, 12) * 35}ms` }}>
      <button type="button" onClick={onOpen} title={item.title} className="group block w-full rounded-xl text-left outline-none">
        <Poster
          item={item}
          className="aspect-[2/3] w-full transition-[transform,box-shadow] duration-300 ease-out group-hover:-translate-y-1 group-hover:shadow-float group-focus-visible:-translate-y-1 group-focus-visible:ring-2 group-focus-visible:ring-primary group-focus-visible:ring-offset-2 group-focus-visible:ring-offset-background"
        />
        <span className="mt-2 line-clamp-2 text-label font-semibold leading-snug text-on-surface">{item.title}</span>
        {item.year ? <span className="block text-caption text-on-surface-variant">{item.year}</span> : null}
      </button>
    </li>
  );
}

/** Lugar dos pôsteres enquanto o catálogo carrega: mesmo tamanho, para nada pular quando chegam. */
function PosterSkeletons({ count, className = '' }: { count: number; className?: string }) {
  return (
    <>
      {Array.from({ length: count }, (_, index) => (
        <li key={`skeleton-${index}`} aria-hidden className={className}>
          <div className="aspect-[2/3] w-full animate-pulse rounded-xl bg-surface-container-high" style={{ animationDelay: `${index * 80}ms` }} />
          <div className="mt-2 h-3.5 w-4/5 animate-pulse rounded bg-surface-container-high" />
          <div className="mt-1.5 h-3 w-1/3 animate-pulse rounded bg-surface-container-high" />
        </li>
      ))}
    </>
  );
}

const HERO_SLIDE_MS = 8000;

/**
 * Destaques em carrossel: os fundos trocam em fade com um leve zoom, o texto sobe a cada slide e a
 * barra do ponto ativo mostra o tempo até o próximo. Mouse ou foco em cima pausam a troca.
 */
function FeaturedCarousel({ items, index, onPick, onOpen }: { items: PluginItem[]; index: number; onPick: (index: number) => void; onOpen: () => void }) {
  const [paused, setPaused] = useState(false);
  const item = items[index];
  const count = items.length;
  if (!item) return null;
  const go = (delta: number) => onPick((index + delta + count) % count);
  const arrow = 'grid h-8 w-8 place-items-center rounded-full bg-black/45 text-white backdrop-blur-sm transition-colors duration-200 hover:bg-black/80';
  return (
    <section
      aria-roledescription="carrossel"
      aria-label="Destaques"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={() => setPaused(false)}
      className="group/hero relative -mx-6 mt-4 shrink-0 animate-fade-in overflow-hidden md:-mx-10"
    >
      <div className="relative aspect-[2.2/1] max-h-[460px] min-h-64 w-full bg-surface-container">
        {items.map((entry, slide) => {
          const image = entry.background || entry.poster;
          if (!image) return null;
          const active = slide === index;
          return (
            <img
              key={entry.id}
              src={image}
              alt=""
              aria-hidden
              decoding="async"
              referrerPolicy="no-referrer"
              className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-700 ease-out will-change-transform ${active ? 'opacity-100' : 'opacity-0'}`}
              style={active ? { animation: `hero-settle ${HERO_SLIDE_MS + 1000}ms ease-out both` } : undefined}
            />
          );
        })}
        <div className="absolute inset-0 bg-gradient-to-r from-black via-black/55 to-black/10" />
        <div className="absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-background to-transparent" />
        <div key={item.id} className="absolute inset-0 flex animate-rise-in flex-col justify-end p-6 md:justify-center md:p-10">
          {item.logo ? (
            <img src={item.logo} alt={item.title} referrerPolicy="no-referrer" className="max-h-28 max-w-md object-contain object-left" />
          ) : (
            <h2 className="max-w-xl text-hero font-bold text-white">{item.title}</h2>
          )}
          <p className="mt-3 flex flex-wrap gap-x-3 text-label font-semibold text-white/85">
            {item.year ? <span>{item.year}</span> : null}
            {isSeriesType(item.stremio?.type) ? <span>Série</span> : item.stremio?.type === 'movie' ? <span>Filme</span> : null}
            {item.genres?.length ? <span>{item.genres.slice(0, 3).join(' · ')}</span> : null}
          </p>
          {item.description ? <p className="mt-3 line-clamp-3 max-w-xl text-label leading-relaxed text-white/75">{item.description}</p> : null}
          <Button variant="primary" size="lg" icon="info" onClick={onOpen} className="mt-5 w-fit">Ver detalhes</Button>
        </div>
        {count > 1 && (
          <>
            {/* Setas junto dos pontos: no meio do slide elas cobriam o texto do destaque. */}
            <div className="absolute bottom-4 right-6 z-10 flex items-center gap-1.5 md:right-10">
              <button type="button" aria-label="Destaque anterior" onClick={() => go(-1)} className={`${arrow} mr-1`}>
                <Icon name="chevron_left" size={18} />
              </button>
              {items.map((entry, dot) => (
                <button
                  key={entry.id}
                  type="button"
                  aria-label={`Destaque ${dot + 1}: ${entry.title}`}
                  aria-pressed={dot === index}
                  onClick={() => onPick(dot)}
                  className={`relative h-1.5 overflow-hidden rounded-full transition-[width,background-color] duration-300 ${dot === index ? 'w-8 bg-white/35' : 'w-1.5 bg-white/45 hover:bg-white/70'}`}
                >
                  {dot === index && (
                    <span
                      key={`fill-${index}`}
                      aria-hidden
                      onAnimationEnd={() => go(1)}
                      className="hero-timer absolute inset-0 origin-left bg-white"
                      style={{ animation: `hero-fill ${HERO_SLIDE_MS}ms linear forwards`, animationPlayState: paused ? 'paused' : 'running' }}
                    />
                  )}
                </button>
              ))}
              <button type="button" aria-label="Próximo destaque" onClick={() => go(1)} className={`${arrow} ml-1`}>
                <Icon name="chevron_right" size={18} />
              </button>
            </div>
          </>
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
    <section className="mt-2">
      {row?.error && <p role="alert" className="mt-4 text-label text-red-200">{row.error}</p>}
      {row && !row.loading && !row.error && row.items.length === 0 && (
        <p className="mt-4 text-label text-on-surface-variant">Nada encontrado.</p>
      )}
      <ul className="mt-5 grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-x-3 gap-y-5">
        {row?.items.map((item, index) => (
          <PosterTile key={`${catalog.key}:${item.id}`} item={item} index={index} style={OFFSCREEN_TILE} onOpen={() => onOpenItem(catalog.plugin, item)} />
        ))}
        {(row?.loading || loadingMore) && <PosterSkeletons count={loadingMore ? 6 : 18} />}
      </ul>
      {canMore && <div ref={sentinel} className="h-px" />}
    </section>
  );
}

function catalogKind(key: string): CatalogRow['kind'] {
  if (key.startsWith('movie/') || key.includes('/movie/')) return 'movie';
  if (key.startsWith('series/') || key.includes('/series/')) return 'series';
  return 'other';
}

function CategoryChip({ pressed, onClick, children }: { pressed: boolean; onClick: () => void; children: string }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={`shrink-0 rounded-full px-3 py-1 text-label font-semibold ${pressed ? 'bg-white text-black' : 'bg-surface-container text-on-surface hover:bg-surface-container-high'}`}
    >
      {children}
    </button>
  );
}

function catalogRows(key: string, plugin: PartyPlugin): CatalogRow[] {
  if (plugin.catalogs?.length) {
    return plugin.catalogs.map((catalog) => ({
      key: `${key}/${catalog.key}`,
      name: catalog.name,
      title: catalog.name,
      kind: catalogKind(catalog.key),
      plugin,
      supportsSearch: catalog.supportsSearch,
      supportsSkip: catalog.supportsSkip,
      genres: catalog.genres,
      load: (input) => catalog.load(input),
    }));
  }
  return [{
    key,
    name: plugin.name,
    title: plugin.name,
    kind: 'other',
    plugin,
    supportsSearch: true,
    supportsSkip: false,
    genres: [],
    load: (input) => plugin.search(input?.query ?? ''),
  }];
}
