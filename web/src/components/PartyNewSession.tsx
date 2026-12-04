import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CONTINUE_WATCHING_EVENT, loadContinueWatching, type ContinueWatchingEntry } from '../lib/party/continueWatching';
import { formatWarning } from '../lib/party/partyFormats';
import type { PartyStartOptions } from '../lib/party/partyTypes';
import { loadInstalledPlugins, PARTY_PLUGINS_CHANGED_EVENT, pluginKey, toPlugin, type PartyCatalogQuery, type PartyPlugin, type PluginItem } from '../lib/party/plugins';
import { isSeriesType } from '../lib/party/titleShape';
import { posterThumb } from '../lib/party/posterThumb';
import { isTrendingMoviesName, isTrendingSeriesName, trendingHero, withoutHeroItems } from '../lib/party/trendingHero';
import { useEnterAnimation } from '../lib/motion';
import PartyHeader from './PartyHeader';
import Button from './ui/Button';
import Icon from './ui/Icon';
import IconButton from './ui/IconButton';

interface PartyNewSessionProps {
  onBack: () => void;
  onPickFile: (file: File, options?: PartyStartOptions) => void;
  onPickUrl: (url: string, options?: PartyStartOptions) => void;
  /** Vários links: o primeiro abre a sessão, os outros entram na fila da sala, na ordem. */
  onPickUrls?: (urls: string[]) => void;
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
const OFFSCREEN_SECTION = { contentVisibility: 'auto', containIntrinsicSize: 'auto 300px' } as const;
const OFFSCREEN_TILE = { contentVisibility: 'auto', containIntrinsicSize: 'auto 280px' } as const;

export function Poster({ item, className = '' }: { item: PluginItem; className?: string }) {
  const [broken, setBroken] = useState(false);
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
          onError={() => setBroken(true)}
          className="absolute inset-0 h-full w-full object-cover"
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
  const [showLink, setShowLink] = useState(queueMode);
  const [url, setUrl] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const catalogScroll = useRef<HTMLDivElement>(null);
  const screenRoot = useRef<HTMLDivElement>(null);
  useEnterAnimation(screenRoot, [screen, suspended], !suspended);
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
  const input = 'h-9 rounded-lg border border-line bg-surface-container px-3 text-body text-on-surface placeholder:text-subtle';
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

  useEffect(() => {
    if (screen !== 'catalog' || featuredPicks.length < 2) return undefined;
    const timer = window.setInterval(() => {
      setFeaturedIndex((index) => (index + 1) % featuredPicks.length);
    }, 8000);
    return () => window.clearInterval(timer);
  }, [screen, featuredPicks.length]);

  function homeRailItems(catalog: CatalogRow, items: PluginItem[]): PluginItem[] {
    if (catalog.key !== trendingMovies?.key && catalog.key !== trendingSeries?.key) return items;
    const hidden = new Set(featuredPicks.filter((pick) => pick.catalog.key === catalog.key).map((pick) => pick.item.id));
    return withoutHeroItems(items, hidden);
  }
  const choiceCount = (queueMode ? 0 : 1) + 1 + (catalogs.length > 0 ? 1 : 0);

  return (
    <div ref={screenRoot} className="relative flex h-full w-full flex-col overflow-hidden">
      <div className="px-6 pt-8 md:px-10">
        <PartyHeader
          backTo={screen === 'category' || screen === 'search' ? 'Filmes' : screen === 'catalog' ? 'Nova sessão' : queueMode ? 'Fila' : 'Watch party'}
          trail={screen === 'category' || screen === 'search'
            ? ['Watch party', queueMode ? 'Adicionar à fila' : 'Nova sessão', 'Filmes']
            : screen === 'catalog' ? ['Watch party', queueMode ? 'Adicionar à fila' : 'Nova sessão'] : ['Watch party']}
          title={screen === 'category' ? (category?.name ?? 'Catálogo') : screen === 'search' ? 'Buscar' : screen === 'catalog' ? 'Filmes' : queueMode ? 'Adicionar à fila' : 'Nova sessão'}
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

      {screen !== 'home' && showLink && (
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
          <Button type="submit" variant="primary" iconRight={queueMode ? undefined : 'chevron_right'} disabled={!url.trim()}>{queueMode ? 'Adicionar à fila' : 'Continuar'}</Button>
        </form>
      )}

      {screen !== 'home' && error && (
        <p role="alert" className="mt-3 rounded-lg border border-red-400/40 bg-red-950/50 px-3 py-2 text-label text-red-200">
          {error}
        </p>
      )}

      {screen === 'home' && !queueMode && (
        <div className="flex flex-1 items-center justify-center py-10">
          <form
            className="flex w-full max-w-3xl flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              confirmChoice();
            }}
          >
            <div role="radiogroup" aria-label="De onde vem o vídeo" className="grid w-full grid-cols-1 gap-4 sm:grid-cols-3">
              <Choice
                icon="upload_file"
                label="Arquivo do computador"
                selected={choice === 'file'}
                onClick={() => {
                  setChoice('file');
                  inputRef.current?.click();
                }}
              />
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
                  placeholder="https://…/filme.mp4 (link direto de MP4 ou WebM)"
                  aria-label="Link direto do vídeo"
                  className="h-10 min-w-0 flex-1 rounded-xl border border-line bg-surface-container px-4 text-body text-on-surface placeholder:text-subtle"
                />
                <Button variant="secondary" icon="add" disabled={!urlValid} onClick={addLink}>Adicionar</Button>
              </div>
            )}
            {choice === 'link' && links.length > 0 && (
              <div className="animate-fade-in rounded-2xl border border-line bg-surface-container p-3">
                <p className="px-1 pb-2 text-label font-semibold text-on-surface">
                  Ordem da sessão <span className="font-normal text-subtle">· o primeiro abre a sessão, os outros entram na fila da sala</span>
                </p>
                <ol className="flex flex-col gap-1.5">
                  {links.map((link, index) => (
                    <li key={link} className="flex items-center gap-2 rounded-xl bg-surface px-3 py-2">
                      <span className={`grid h-6 w-6 shrink-0 place-items-center rounded-full text-caption font-bold ${index === 0 ? 'bg-primary-container text-on-primary' : 'bg-surface-container-highest text-on-surface-variant'}`}>{index + 1}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-label font-semibold text-on-surface">{linkFileName(link)}</span>
                        <span className="block truncate text-caption text-subtle">{index === 0 ? 'Toca primeiro' : 'Na fila'} · {link}</span>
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
              <Button type="submit" variant="primary" size="lg" icon="check" disabled={!ready}>Confirmar</Button>
            </div>
          </form>
        </div>
      )}

      {screen === 'home' && queueMode && (
        <div className="flex flex-1 items-center justify-center py-10">
          <div className="flex w-full max-w-3xl flex-col gap-4">
            {!queueMode && picked && (
              <div className="rounded-xl border border-line bg-surface-container p-4">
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
                  <Button variant="primary" iconRight="chevron_right" onClick={() => onPickFile(picked)}>Continuar</Button>
                  <Button variant="ghost" onClick={() => setPicked(null)}>Cancelar</Button>
                </div>
              </div>
            )}
            {showLink && (
              <form
                className="flex flex-wrap gap-2"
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
                <Button type="submit" variant="primary" iconRight={queueMode ? undefined : 'chevron_right'} disabled={!url.trim()}>{queueMode ? 'Adicionar à fila' : 'Continuar'}</Button>
              </form>
            )}
            {error && (
              <p role="alert" className="rounded-lg border border-red-400/40 bg-red-950/50 px-3 py-2 text-label text-red-200">
                {error}
              </p>
            )}
          <div className={`grid w-full grid-cols-1 gap-4 ${choiceCount > 2 ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
            {!queueMode && (
              <Choice icon="upload_file" label="Arquivo do computador" onClick={() => inputRef.current?.click()} />
            )}
            <Choice icon="link" label="Colar link" onClick={() => setShowLink((value) => !value)} />
            {catalogs.length > 0 && (
              <Choice icon="theaters" label="Filmes" onClick={openCatalog} />
            )}
          </div>
          </div>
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
        <FeaturedSlide
          item={featured.item}
          count={featuredPicks.length}
          index={Math.min(featuredIndex, featuredPicks.length - 1)}
          onPick={(index) => setFeaturedIndex(index)}
          onOpen={() => openCatalogItem(featured.catalog.plugin, featured.item)}
        />
      )}
      {screen === 'catalog' && continueItems.length > 0 && (
        <section className="mt-6">
          <h2 className="text-callout font-semibold text-on-surface">Continuar assistindo</h2>
          <PosterRail label="Continuar assistindo" count={continueItems.length}>
            {continueItems.map((entry) => {
              const plugin = plugins.find(({ plugin: candidate }) => candidate.id === entry.pluginId)?.plugin;
              if (!plugin) return null;
              return (
                <li key={`${entry.pluginId}:${entry.item.id}`} className="w-36 shrink-0">
                  <button type="button" onClick={() => openCatalogItem(plugin, entry.item)} className="block w-full text-left">
                    <Poster item={entry.item} className="aspect-[2/3] w-full" />
                    <span className="mt-2 block truncate text-label font-semibold text-on-surface">{entry.item.title}</span>
                    {entry.item.year ? <span className="block text-caption text-on-surface-variant">{entry.item.year}</span> : null}
                  </button>
                </li>
              );
            })}
          </PosterRail>
        </section>
      )}
      {screen === 'search' && searchCatalog && (
        <ul className="mt-5 grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-x-3 gap-y-5">
          {(rows[searchCatalog.key]?.items ?? []).map((item) => (
            <li key={`${searchCatalog.key}:${item.id}`}>
              <button type="button" onClick={() => openCatalogItem(searchCatalog.plugin, item)} className="block w-full text-left" title={item.title}>
                <Poster item={item} className="aspect-[2/3] w-full" />
                <span className="mt-2 block truncate text-label font-semibold text-on-surface">{item.title}</span>
                {item.year ? <span className="block text-caption text-on-surface-variant">{item.year}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      )}
      {screen === 'search' && searchCatalog && rows[searchCatalog.key] && !rows[searchCatalog.key]?.loading && !rows[searchCatalog.key]?.error && rows[searchCatalog.key]?.items.length === 0 && (
        <p className="mt-3 text-label text-on-surface-variant">Nada encontrado.</p>
      )}
      {screen === 'search' && searchCatalog && rows[searchCatalog.key]?.loading && (
        <p className="mt-3 text-label text-on-surface-variant">Buscando…</p>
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
            {row?.loading && <p className="mt-3 text-label text-on-surface-variant">Buscando…</p>}
            {row && !row.loading && !row.error && row.items.length === 0 && (
              <p className="mt-3 text-label text-on-surface-variant">Nada encontrado.</p>
            )}
            <PosterRail label={catalog.name} count={Math.min(railItems.length, RAIL_LIMIT)}>
              {railItems.slice(0, RAIL_LIMIT).map((item) => (
                <li key={`${catalog.key}:${item.id}`} className="w-36 shrink-0">
                  <button
                    type="button"
                    onClick={() => openCatalogItem(catalog.plugin, item)}
                    className="block w-full text-left"
                    title={item.title}
                  >
                    <Poster item={item} className="aspect-[2/3] w-full" />
                    <span className="mt-2 block truncate text-label font-semibold text-on-surface">{item.title}</span>
                    {item.year ? <span className="block text-caption text-on-surface-variant">{item.year}</span> : null}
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

function FeaturedSlide({ item, count, index, onPick, onOpen }: { item: PluginItem; count: number; index: number; onPick: (index: number) => void; onOpen: () => void }) {
  const image = item.background || item.poster;
  return (
    <section className="relative -mx-6 mt-4 min-h-64 shrink-0 overflow-hidden md:-mx-10">
      {image ? <img src={image} alt="" decoding="async" referrerPolicy="no-referrer" className="aspect-[2.2/1] max-h-[460px] min-h-64 w-full object-cover" /> : <div className="aspect-[2.2/1] max-h-[460px] min-h-64 bg-surface-container" />}
      <div className="absolute inset-0 bg-gradient-to-r from-black via-black/55 to-black/10" />
      <div className="absolute inset-0 flex flex-col justify-end p-6 md:justify-center md:p-10">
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
        {item.description ? <p className="mt-3 max-w-xl line-clamp-3 text-label leading-relaxed text-white/75">{item.description}</p> : null}
        <button type="button" onClick={onOpen} className="mt-5 w-fit rounded-full bg-white px-5 py-2.5 text-body font-bold text-black">
          Ver detalhes
        </button>
      </div>
      {count > 1 && (
        <div className="absolute bottom-4 right-6 flex gap-1.5 md:right-10">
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
