import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { CONTINUE_WATCHING_EVENT, loadContinueWatching, type ContinueWatchingEntry } from '../lib/party/continueWatching';
import { isPlayablePartyLink, PLAYABLE_LINK_ERROR } from '../lib/party/playableLink';
import type { PartyStartOptions } from '../lib/party/partyTypes';
import { loadInstalledPlugins, PARTY_PLUGINS_CHANGED_EVENT, pluginKey, toPlugin, type PartyCatalogQuery, type PartyPlugin, type PluginItem } from '../lib/party/plugins';
import { animeLoader, isAnimation, isAnimeCatalog, japaneseOption } from '../lib/party/animeCatalog';
import { isSeriesType } from '../lib/party/titleShape';
import { posterThumb } from '../lib/party/posterThumb';
import { isTrendingMoviesName, isTrendingSeriesName, trendingHero, withoutHeroItems } from '../lib/party/trendingHero';
import { MotionConfig } from 'motion/react';
import ScreenTransition, { useScreenDirection } from './ScreenTransition';
import PartyHeader from './PartyHeader';
import ScrollRail from './ui/ScrollRail';
import Button from './ui/Button';
import { FeedbackBanner } from './ui/FeedbackBanner';
import Icon from './ui/Icon';
import IconButton from './ui/IconButton';
import { isTauriDesktop } from '../lib/utils';
import { AppTitlebar } from './ui/AppWindowControls';

interface PartyNewSessionProps {
  /** Reutiliza a barra da Room; não desenha uma segunda barra de janela. */
  embeddedInRoom?: boolean;
  onBack: () => void;
  onClose?: () => void;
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

/** Títulos por fileira na lista. O catálogo inteiro abre no botão da fileira. */
const RAIL_LIMIT = 30;
/** Profundidade de cada tela: ir mais fundo entra pela direita, voltar entra pela esquerda. */
const SCREEN_DEPTH = { home: 0, catalog: 1, category: 2 } as const;

// content-visibility recorta o que sai da caixa (contém a pintura): a seção ocupa a largura toda,
// com o mesmo recuo por dentro, para a faixa de ponta a ponta e as setas não serem cortadas.
// Os pôsteres da grade ficam sem isso: o pôster sobe no hover e a sombra seria recortada.
const OFFSCREEN_SECTION = { contentVisibility: 'auto', containIntrinsicSize: 'auto 300px' } as const;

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

type BrowseKind = 'all' | 'movie' | 'series' | 'anime';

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
export default function PartyNewSession({ embeddedInRoom = false, onBack, onClose, onPickUrl, onPickUrls, onOpenItem, onOpenSettings, error = null, queueMode = false, initialScreen = 'home', suspended = false }: PartyNewSessionProps) {
  const [installed, setInstalled] = useState(() => loadInstalledPlugins());
  const plugins = useMemo(() => installed.map((item) => ({ key: pluginKey(item), plugin: toPlugin(item) })), [installed]);
  const catalogs = useMemo(
    () => plugins.flatMap(({ key, plugin }) => (plugin.catalogs?.length ? catalogRows(key, plugin) : [])),
    [plugins],
  );
  const [screen, setScreen] = useState<'home' | 'catalog' | 'category'>(initialScreen);
  const [categoryKey, setCategoryKey] = useState<string | null>(null);
  const [continueItems, setContinueItems] = useState<ContinueWatchingEntry[]>(() => loadContinueWatching());
  const [featuredIndex, setFeaturedIndex] = useState(0);
  const [query, setQuery] = useState('');
  // Busca escondida atrás da lupa: o campo só aparece quando a pessoa pede.
  const [searchOpen, setSearchOpen] = useState(false);
  // Abas da home, como nos streamings: tudo, só filmes, só séries ou só animes. As categorias seguem a aba.
  const [browse, setBrowse] = useState<BrowseKind>('all');
  const [rows, setRows] = useState<Record<string, { items: PluginItem[]; loading: boolean; error: string | null; exhausted: boolean }>>({});
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  // Abrir o catálogo de novo pede as fileiras outra vez (o addon pode ter novidades).
  const [reloadToken, setReloadToken] = useState(0);
  const [catalogBoot, setCatalogBoot] = useState(false);
  const bootToken = useRef(0);
  const [choice, setChoice] = useState<'link' | null>(null);
  const [links, setLinks] = useState<string[]>([]);
  const [url, setUrl] = useState('');
  const catalogScroll = useRef<HTMLDivElement>(null);
  const direction = useScreenDirection(SCREEN_DEPTH[screen]);
  const savedScroll = useRef(0);
  const movieCatalogs = catalogs.filter((catalog) => catalog.kind === 'movie');
  const seriesCatalogs = catalogs.filter((catalog) => catalog.kind === 'series');
  const otherCatalogs = catalogs.filter((catalog) => catalog.kind === 'other');
  const bothKinds = movieCatalogs.length > 0 && seriesCatalogs.length > 0;
  const animeCatalogs = useMemo(() => animeRows(catalogs), [catalogs]);
  const browseCatalogs = browse === 'movie' ? movieCatalogs : browse === 'series' ? seriesCatalogs : browse === 'anime' ? animeCatalogs : catalogs;
  const term = query.trim();
  const searching = screen === 'catalog' && term.length > 0;
  // Resultados da busca: o primeiro catálogo de cada tipo que aceita busca, na aba atual.
  // A chave leva o termo, para cada busca ter a própria linha e as fileiras da home ficarem intactas.
  const searchTargets = useMemo<CatalogRow[]>(() => {
    if (!term) return [];
    const kinds: Array<'movie' | 'series'> = browse === 'all' || browse === 'anime' ? ['movie', 'series'] : [browse];
    const targets = kinds.flatMap((kind) => {
      const catalog = catalogs.find((candidate) => candidate.kind === kind && candidate.supportsSearch);
      return catalog ? [{ catalog, label: `${kind === 'series' ? 'Séries' : 'Filmes'}${browse === 'anime' ? ' de anime' : ''}` }] : [];
    });
    if (targets.length === 0 && browse === 'all') {
      const other = catalogs.find((candidate) => candidate.supportsSearch);
      if (other) targets.push({ catalog: other, label: other.name });
    }
    return targets.map(({ catalog, label }) => ({
      ...catalog,
      key: `busca:${browse === 'anime' ? 'anime:' : ''}${term}:${catalog.key}`,
      title: `${label} para “${term}”`,
      load: async (input?: PartyCatalogQuery) => {
        const items = await catalog.load({ ...input, query: term });
        return browse === 'anime' ? items.filter(isAnimation) : items;
      },
    }));
  }, [catalogs, browse, term]);
  const category = [...catalogs, ...animeCatalogs].find((catalog) => catalog.key === categoryKey) ?? null;
  const visible = browseCatalogs;
  const shown = screen === 'home'
    ? []
    : searching
      ? searchTargets
      : category && !browseCatalogs.includes(category) ? [...browseCatalogs, category] : browseCatalogs;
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
    // Só busca o que ainda não chegou: trocar de aba ou fechar a busca não recarrega as fileiras.
    const pending = shown.filter((catalog) => {
      const row = rowsRef.current[catalog.key];
      return !row || row.loading || row.error;
    });
    if (pending.length === 0) return undefined;
    setRows((prev) => ({
      ...prev,
      ...Object.fromEntries(pending.map((catalog) => [catalog.key, { items: [], loading: true, error: null, exhausted: false }])),
    }));
    const timer = window.setTimeout(() => {
      for (const catalog of pending) {
        catalog
          .load()
          .then((items) => !cancelled && setRows((prev) => ({ ...prev, [catalog.key]: { items, loading: false, error: null, exhausted: false } })))
          .catch((reason: unknown) => {
            if (cancelled) return;
            const message = reason instanceof Error ? reason.message : 'Falha na busca.';
            setRows((prev) => ({ ...prev, [catalog.key]: { items: [], loading: false, error: message, exhausted: false } }));
          });
      }
    }, searching ? 400 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // shown entra por shownKey para não refazer a busca a cada render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownKey, screen, reloadToken]);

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
    setReloadToken((value) => value + 1);
  }

  const trimmedUrl = url.trim();
  const playable = isPlayablePartyLink(trimmedUrl);
  const linkError = trimmedUrl && !playable ? PLAYABLE_LINK_ERROR : null;
  const ready = choice === 'link' && links.length > 0;
  const hideDesktopHomeHeader = isTauriDesktop() && !embeddedInRoom && !queueMode && screen === 'home';
  const hideDesktopCatalogHeader = isTauriDesktop() && !embeddedInRoom && !queueMode && screen === 'catalog';

  function backFromCatalog() {
    setQuery('');
    setSearchOpen(false);
    bootToken.current += 1;
    setCatalogBoot(false);
    setScreen('home');
  }

  function addLink() {
    if (!playable) return;
    const next = trimmedUrl;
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
    if (choice === 'link') {
      const next = links.filter((link) => isPlayablePartyLink(link));
      if (next.length === 0) return;
      if (onPickUrls) onPickUrls(next);
      else if (next[0]) onPickUrl(next[0]);
    }
  }

  function openCatalogItem(plugin: PartyPlugin, item: PluginItem) {
    savedScroll.current = catalogScroll.current?.scrollTop ?? 0;
    onOpenItem(plugin, item);
  }

  useLayoutEffect(() => {
    if (suspended || screen !== 'catalog') return undefined;
    const node = catalogScroll.current;
    if (!node) return undefined;
    const top = savedScroll.current;
    node.scrollTop = top;
    const frame = requestAnimationFrame(() => {
      if (catalogScroll.current) catalogScroll.current.scrollTop = top;
    });
    return () => cancelAnimationFrame(frame);
  }, [suspended, screen]);

  // Nos animes o destaque sai das próprias fileiras: não há um "em alta" só deles.
  const trendingMovies = browseCatalogs.find((catalog) => catalog.kind === 'movie' && (browse === 'anime' || isTrendingMoviesName(catalog.name))) ?? null;
  const trendingSeries = browseCatalogs.find((catalog) => catalog.kind === 'series' && (browse === 'anime' || isTrendingSeriesName(catalog.name))) ?? null;
  const featuredPicks = useMemo(() => {
    const movies = trendingMovies ? rows[trendingMovies.key]?.items ?? [] : [];
    const series = trendingSeries ? rows[trendingSeries.key]?.items ?? [] : [];
    return trendingHero(movies, series).flatMap((entry) => {
      const catalog = entry.lane === 'movie' ? trendingMovies : trendingSeries;
      return catalog ? [{ catalog, item: entry.item }] : [];
    });
  }, [rows, trendingMovies, trendingSeries]);
  const featured = featuredPicks[Math.min(featuredIndex, Math.max(featuredPicks.length - 1, 0))];
  const catalogNavigation = (
    <>
      {bothKinds && ([['all', 'Início'], ['movie', 'Filmes'], ['series', 'Séries'], ...(animeCatalogs.length > 0 ? [['anime', 'Animes'] as const] : [])] as const).map(([kind, label]) => (
        <button
          key={kind}
          type="button"
          aria-pressed={browse === kind}
          onClick={() => {
            setBrowse(kind);
            setFeaturedIndex(0);
            catalogScroll.current?.scrollTo({ top: 0 });
          }}
          className={`rounded-full px-4 py-2 text-label font-semibold transition-colors duration-quick ${browse === kind ? 'bg-on-surface text-surface' : 'text-on-surface-variant hover:bg-surface-container hover:text-on-surface'}`}
        >
          {label}
        </button>
      ))}
      <CategoryMenu
        groups={browse === 'all'
          ? [{ label: 'Filmes', items: movieCatalogs }, { label: 'Séries', items: seriesCatalogs }, { label: 'Outros', items: otherCatalogs }]
          : [{ label: browse === 'anime' ? 'Animes' : browse === 'series' ? 'Séries' : 'Filmes', items: browseCatalogs }]}
        onPick={(catalog) => {
          savedScroll.current = catalogScroll.current?.scrollTop ?? 0;
          setCategoryKey(catalog.key);
          setScreen('category');
        }}
      />
    </>
  );
  const searchToggle = (compact = false) => catalogs.length > 0 && (
    <SearchToggle
      compact={compact}
      open={searchOpen}
      value={query}
      placeholder={browse === 'anime' ? 'Buscar animes' : browse === 'series' ? 'Buscar séries' : browse === 'movie' ? 'Buscar filmes' : 'Buscar filmes e séries'}
      onOpen={() => setSearchOpen(true)}
      onChange={(value) => {
        setQuery(value);
        catalogScroll.current?.scrollTo({ top: 0 });
      }}
      onClose={() => {
        setQuery('');
        setSearchOpen(false);
      }}
    />
  );


  function homeRailItems(catalog: CatalogRow, items: PluginItem[]): PluginItem[] {
    if (catalog.key !== trendingMovies?.key && catalog.key !== trendingSeries?.key) return items;
    const hidden = new Set(featuredPicks.filter((pick) => pick.catalog.key === catalog.key).map((pick) => pick.item.id));
    return withoutHeroItems(items, hidden);
  }

  return (
    <ScreenTransition screenKey={screen} direction={direction}>
    <div className="relative flex h-full w-full flex-col overflow-hidden">
      <div className="relative z-10 px-6 pb-3 md:px-10">
        {hideDesktopHomeHeader && (
          <AppTitlebar onClose={onClose} className="absolute inset-x-0 top-0 z-20 h-8" />
        )}
        {!hideDesktopHomeHeader && !hideDesktopCatalogHeader && (
          <PartyHeader
            embeddedInRoom={embeddedInRoom}
            onClose={onClose}
            showControls={!queueMode}
            backTo={screen === 'category' ? (bothKinds ? 'Filmes e séries' : 'Filmes') : screen === 'catalog' ? 'Nova sessão' : queueMode ? 'Fila' : 'Watch party'}
            trail={screen === 'category'
              ? ['Watch party', queueMode ? 'Adicionar conteúdo' : 'Nova sessão', bothKinds ? 'Filmes e séries' : 'Filmes']
              : screen === 'catalog' ? ['Watch party', queueMode ? 'Adicionar conteúdo' : 'Nova sessão'] : ['Watch party']}
            title={screen === 'category' ? (category?.name ?? 'Catálogo') : screen === 'catalog' ? (bothKinds ? 'Filmes e séries' : 'Filmes') : queueMode ? 'Adicionar conteúdo' : 'Nova sessão'}
            onBack={() => {
              if (screen === 'category') {
                setScreen('catalog');
                setCategoryKey(null);
                return;
              }
              if (screen === 'catalog') {
                backFromCatalog();
                return;
              }
              onBack();
            }}
          >
            {screen === 'catalog' && searchToggle()}
          </PartyHeader>
        )}
        {screen === 'catalog' && (catalogs.length > 0 || hideDesktopCatalogHeader) && (
          hideDesktopCatalogHeader ? (
            <AppTitlebar onClose={onClose} className="pt-4">
              <nav aria-label="Navegar no catálogo" className="flex min-w-0 flex-1 items-center gap-2">
                <button type="button" aria-label="Voltar" onClick={backFromCatalog} className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-surface-container-high text-on-surface transition-colors hover:bg-surface-container-highest">
                  <Icon name="arrow_back" size={20} />
                </button>
                {catalogNavigation}
                <div className="ml-auto flex items-center gap-2">{searchToggle(true)}</div>
              </nav>
            </AppTitlebar>
          ) : (
            <nav aria-label="Navegar no catálogo" className="mt-4 flex flex-wrap items-center gap-2">
              {catalogNavigation}
            </nav>
          )
        )}
      </div>

      <div className="relative min-h-0 flex-1">
      <div ref={catalogScroll} data-catalog-scroll className="flex h-full flex-col overflow-auto px-6 pb-6 md:px-10">

      {screen !== 'home' && error && (
        <FeedbackBanner tone="error" message={error} className="mt-3" />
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
            <div role="radiogroup" aria-label="De onde vem o vídeo" className="grid w-full grid-cols-1 gap-4 sm:grid-cols-2">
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
            {choice === 'link' && (
              <div className="flex animate-fade-in flex-col gap-2">
                <div className="flex gap-2">
                  <input
                    autoFocus
                    value={url}
                    onChange={(event) => setUrl(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && playable) {
                        event.preventDefault();
                        addLink();
                      }
                    }}
                    placeholder={queueMode ? 'YouTube ou Vimeo' : 'YouTube ou Vimeo'}
                    aria-label="Link direto do vídeo"
                    aria-invalid={linkError ? true : undefined}
                    aria-describedby={linkError ? 'party-link-error' : undefined}
                    className={`h-10 min-w-0 flex-1 rounded-xl border bg-surface-container px-4 text-body text-on-surface placeholder:text-subtle ${linkError ? 'border-red-400/60' : 'border-line'}`}
                  />
                  <Button variant="secondary" icon="add" disabled={!playable} onClick={addLink} className="!h-10 !rounded-xl">Adicionar</Button>
                </div>
                {linkError && (
                  <FeedbackBanner id="party-link-error" tone="error" message={linkError} />
                )}
              </div>
            )}
            {choice === 'link' && links.length > 0 && (
              <div className="animate-fade-in rounded-2xl border border-line bg-surface-container p-3">
                <p className="px-1 pb-2 text-label font-semibold text-on-surface">
                  Ordem da sessão <span className="font-normal text-subtle">{queueMode ? '· entram na fila da sala, nesta ordem' : '· o primeiro abre a sessão, os outros entram na fila da sala'}</span>
                </p>
                <ol className="flex flex-col gap-2">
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
            {error && <FeedbackBanner tone="error" message={error} />}
            <div className="flex items-center justify-end gap-3">
              {!ready && !(choice === 'link' && linkError) && <span className="text-label text-subtle">{choice === 'link' ? (playable ? 'Adicione o link para continuar' : 'Cole o link para continuar') : 'Escolha de onde vem o vídeo'}</span>}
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
            return category.load({ skip: row.items.length }).then((extra) => {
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
      {plugins.length === 0 && (
        <p className="mt-6 text-body text-on-surface-variant">Nenhum plugin instalado. Instale um nas configurações, ou use um arquivo ou link.</p>
      )}
      {searching && searchTargets.length === 0 && plugins.length > 0 && (
        <p className="mt-6 text-body text-on-surface-variant">Nenhum catálogo instalado aceita busca.</p>
      )}
      {screen === 'catalog' && !searching && featured && (
        <FeaturedCarousel
          items={featuredPicks.map((pick) => pick.item)}
          index={Math.min(featuredIndex, featuredPicks.length - 1)}
          onPick={(index) => setFeaturedIndex(index)}
          onOpen={() => openCatalogItem(featured.catalog.plugin, featured.item)}
        />
      )}
      {screen === 'catalog' && !searching && !featured && catalogBoot && (trendingMovies || trendingSeries) && (
        <div aria-hidden className="relative -mx-6 mt-4 aspect-video max-h-[72vh] min-h-72 shrink-0 animate-pulse bg-surface-container md:-mx-10" />
      )}
      {screen === 'catalog' && !searching && browse === 'all' && continueItems.length > 0 && (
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
      {screen === 'catalog' && shown.map((catalog) => {
        const row = rows[catalog.key];
        const railItems = homeRailItems(catalog, row?.items ?? []);
        return (
          <section key={catalog.key} className="-mx-6 mt-6 px-6 md:-mx-10 md:px-10" style={OFFSCREEN_SECTION}>
            <div className="flex items-center gap-3">
              <h2 className="min-w-0 flex-1 truncate text-callout font-semibold text-on-surface">
                {catalog.title}
              </h2>
              {!searching && <button
                type="button"
                aria-label={`Abrir ${catalog.name}`}
                onClick={() => {
                  savedScroll.current = catalogScroll.current?.scrollTop ?? 0;
                  setCategoryKey(catalog.key);
                  setScreen('category');
                }}
                className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-surface-container text-on-surface hover:bg-surface-container-high"
              >
                <Icon name="chevron_right" size={18} />
              </button>}
            </div>
            {row?.error && <FeedbackBanner tone="error" message={row.error} className="mt-2" />}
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
    </ScreenTransition>
  );
}

function PosterRail({ label, count, children }: { label: string; count: number; children: ReactNode }) {
  // A faixa vai de ponta a ponta da tela (sem cortar pôster na margem).
  return (
    <ScrollRail
      label={label}
      count={count}
      className="-mx-6 -mb-4 mt-1 md:-mx-10"
      trackClassName="scroll-px-6 gap-3 px-6 pb-7 pt-3 md:scroll-px-10 md:px-10"
      arrowLeft="left-6 md:left-10"
      arrowRight="right-6 md:right-10"
    >
      {children}
    </ScrollRail>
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
          <div className="mt-2 h-3 w-1/3 animate-pulse rounded bg-surface-container-high" />
        </li>
      ))}
    </>
  );
}

const HERO_SLIDE_MS = 5000;

/**
 * Destaques em carrossel: os fundos trocam num fade longo com zoom e deslize (Ken Burns), o texto
 * do slide que sai sobe e some enquanto o do próximo entra em cascata (logo, linha, sinopse, botão)
 * e a barra do ponto ativo mostra o tempo até o próximo. Ponteiro ou foco em "Ver detalhes" pausam a troca.
 */
function FeaturedCarousel({ items, index, onPick, onOpen }: {
  items: PluginItem[];
  index: number;
  onPick: (index: number) => void;
  onOpen: () => void;
}) {
  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(false);
  const hold = useRef({ hover: false, focus: false });
  const detailsRef = useRef<HTMLButtonElement>(null);
  // O slide que está saindo continua o movimento durante o fade; sem isso ele "pula" de volta.
  const shownIndex = useRef(index);
  const leavingIndex = useRef<number | null>(null);
  if (shownIndex.current !== index) {
    leavingIndex.current = shownIndex.current;
    shownIndex.current = index;
  }

  const setDetailsHold = (source: 'hover' | 'focus', active: boolean) => {
    hold.current[source] = active;
    const next = hold.current.hover || hold.current.focus;
    pausedRef.current = next;
    setPaused(next);
  };

  const item = items[index];
  // Troca de slide desmonta o botão. Relê hover e foco no botão novo para o timer não ficar preso.
  useEffect(() => {
    const button = detailsRef.current;
    const hover = Boolean(button?.matches(':hover'));
    const focus = Boolean(button && document.activeElement === button);
    hold.current.hover = hover;
    hold.current.focus = focus;
    const next = hover || focus;
    pausedRef.current = next;
    setPaused((current) => (current === next ? current : next));
  }, [index, item?.id]);

  const count = items.length;
  if (!item) return null;
  const leaving = leavingIndex.current !== null && leavingIndex.current !== index ? items[leavingIndex.current] : undefined;
  const go = (delta: number) => onPick((index + delta + count) % count);
  return (
    <MotionConfig reducedMotion="never">
    <section
      aria-roledescription="carrossel"
      aria-label="Destaques"
      className="group/hero relative -mx-6 mt-4 shrink-0 animate-fade-in overflow-hidden md:-mx-10"
    >
      <div className="relative aspect-video max-h-[72vh] min-h-72 w-full bg-surface-container">
        <div className="absolute inset-x-0 -top-[30%] bottom-0 overflow-hidden">
          {items.map((entry, slide) => {
            const image = entry.background || entry.poster;
            if (!image) return null;
            const active = slide === index;
            const moving = active || slide === leavingIndex.current;
            const drift = slide % 2 ? 'hero-drift-left' : 'hero-drift-right';
            return (
              <div
                key={entry.id}
                aria-hidden
                className={`absolute inset-0 transition-opacity duration-[1200ms] ease-in-out ${active ? 'opacity-100' : 'opacity-0'}`}
              >
                <div
                  className="hero-anim absolute inset-0 will-change-transform"
                  style={moving ? { animation: `${drift} ${HERO_SLIDE_MS}ms linear both` } : undefined}
                >
                  <img
                    src={image}
                    alt=""
                    decoding="async"
                    referrerPolicy="no-referrer"
                    className="absolute inset-0 h-full w-full object-cover object-[center_30%]"
                  />
                </div>
              </div>
            );
          })}
        </div>
        <div className="absolute inset-0 bg-gradient-to-r from-black via-black/55 to-black/10" />
        <div className="absolute inset-x-0 bottom-0 h-32 bg-gradient-to-t from-background via-background/40 to-transparent" />
        <div className="absolute inset-0">
          {leaving && (
            <div key={`out-${leaving.id}`} aria-hidden className="hero-anim hero-text-out pointer-events-none absolute inset-0 flex flex-col justify-end p-6 md:justify-center md:p-10">
              <HeroText item={leaving} onOpen={onOpen} />
            </div>
          )}
          <div key={item.id} className="absolute inset-0 flex flex-col justify-end p-6 md:justify-center md:p-10">
            <HeroText item={item} onOpen={onOpen} entering detailsRef={detailsRef} onDetailsHold={setDetailsHold} />
          </div>
        </div>
        {count > 1 && (
          <div className="absolute bottom-4 right-6 z-10 flex items-center gap-2 md:right-10">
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
                    onAnimationEnd={(event) => {
                      if (event.animationName !== 'hero-fill' || pausedRef.current) return;
                      go(1);
                    }}
                    className="hero-timer absolute inset-0 origin-left bg-white"
                    style={{ animation: `hero-fill ${HERO_SLIDE_MS}ms linear forwards`, animationPlayState: paused ? 'paused' : 'running' }}
                  />
                )}
              </button>
            ))}
          </div>
        )}
      </div>
    </section>
    </MotionConfig>
  );
}

/** Logo (ou título), linha de ano · tipo · gêneros, sinopse e botão. Ao entrar, cada parte chega em sequência. */
function HeroText({ item, onOpen, entering = false, detailsRef, onDetailsHold }: {
  item: PluginItem;
  onOpen: () => void;
  entering?: boolean;
  detailsRef?: React.RefObject<HTMLButtonElement>;
  onDetailsHold?: (source: 'hover' | 'focus', active: boolean) => void;
}) {
  const step = (delayMs: number, name = 'hero-in'): CSSProperties | undefined =>
    entering ? { animation: `${name} 700ms cubic-bezier(0.16, 1, 0.3, 1) ${delayMs}ms both` } : undefined;
  const enter = entering ? 'hero-anim' : '';
  return (
    <>
      <div className={enter} style={step(250, 'hero-logo-in')}>
        {item.logo ? (
          <img
            src={item.logo}
            alt={item.title}
            referrerPolicy="no-referrer"
            className={`max-h-28 max-w-md origin-left object-contain object-left drop-shadow-[0_4px_18px_rgba(0,0,0,0.55)] ${entering ? 'hero-anim' : ''}`}
            style={entering ? { animation: `hero-logo-breathe ${HERO_SLIDE_MS}ms ease-out 950ms both` } : undefined}
          />
        ) : (
          <h2 className="max-w-xl text-hero font-bold text-white">{item.title}</h2>
        )}
      </div>
      <p className={`mt-4 flex flex-wrap gap-x-3 text-label font-semibold text-white/90 ${enter}`} style={step(420)}>
        {item.year ? <span>{item.year}</span> : null}
        {isSeriesType(item.stremio?.type) ? <span>Série</span> : item.stremio?.type === 'movie' ? <span>Filme</span> : null}
        {item.genres?.length ? <span>{item.genres.slice(0, 3).join(' · ')}</span> : null}
      </p>
      {item.description ? (
        <p className={`mt-3 line-clamp-3 max-w-xl text-body leading-relaxed text-white/80 ${enter}`} style={step(540)}>{item.description}</p>
      ) : null}
      <div className={`mt-6 ${enter}`} style={step(660)}>
        <Button
          ref={entering ? detailsRef : undefined}
          variant="primary"
          size="lg"
          icon="info"
          onClick={onOpen}
          tabIndex={entering ? undefined : -1}
          onMouseEnter={entering ? () => onDetailsHold?.('hover', true) : undefined}
          onMouseLeave={entering ? () => onDetailsHold?.('hover', false) : undefined}
          onFocus={entering ? () => onDetailsHold?.('focus', true) : undefined}
          onBlur={entering ? () => onDetailsHold?.('focus', false) : undefined}
          className="rounded-full px-7 shadow-float"
        >
          Ver detalhes
        </Button>
      </div>
    </>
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
      {row?.error && <FeedbackBanner tone="error" message={row.error} className="mt-4" />}
      {row && !row.loading && !row.error && row.items.length === 0 && (
        <p className="mt-4 text-label text-on-surface-variant">Nada encontrado.</p>
      )}
      <ul className="mt-5 grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-x-3 gap-y-5">
        {row?.items.map((item, index) => (
          <PosterTile key={`${catalog.key}:${item.id}`} item={item} index={index} onOpen={() => onOpenItem(catalog.plugin, item)} />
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

/** Fileiras da aba Animes: séries, filmes e os catálogos de addons que já são só de anime. */
function animeRows(catalogs: CatalogRow[]): CatalogRow[] {
  const ready = catalogs.filter(isAnimeCatalog);
  const derived = (['series', 'movie'] as const).flatMap((kind) => {
    const catalog = catalogs.find((item) => item.kind === kind && !isAnimeCatalog(item) && japaneseOption(item.genres));
    const genre = catalog && japaneseOption(catalog.genres);
    if (!catalog || !genre) return [];
    const name = kind === 'series' ? 'Séries de anime' : 'Filmes de anime';
    return [{ ...catalog, key: `anime:${catalog.key}`, name, title: name, supportsSearch: false, load: animeLoader(catalog.load, genre) }];
  });
  return [...derived, ...ready];
}

/**
 * Lupa do cabeçalho. Fechada é só o ícone; ao clicar vira o campo (abre para a esquerda e já
 * recebe o foco). Esc, o X ou sair do campo vazio fecham de volta.
 */
function SearchToggle({ open, value, placeholder, onOpen, onChange, onClose, compact = false }: {
  open: boolean;
  value: string;
  placeholder: string;
  onOpen: () => void;
  onChange: (value: string) => void;
  onClose: () => void;
  compact?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    if (!open) {
      setWide(false);
      return undefined;
    }
    const frame = requestAnimationFrame(() => setWide(true));
    input.current?.focus();
    return () => cancelAnimationFrame(frame);
  }, [open]);
  if (!open) {
    return (
      <button
        type="button"
        aria-label="Buscar"
        onClick={onOpen}
        className={`grid ${compact ? 'h-10 w-10' : 'h-11 w-11'} place-items-center rounded-full bg-surface-container-high text-on-surface transition-colors duration-quick hover:bg-surface-container-highest`}
      >
        <Icon name="search" size={20} />
      </button>
    );
  }
  return (
    <form
      role="search"
      onSubmit={(event) => event.preventDefault()}
      className={`flex ${compact ? 'h-10' : 'h-11'} items-center gap-2 overflow-hidden rounded-full border border-line bg-surface-container-high pl-3 pr-1 transition-[width] duration-300 ease-out ${wide ? 'w-[min(24rem,55vw)]' : compact ? 'w-10' : 'w-11'}`}
    >
      <Icon name="search" size={18} className="shrink-0 text-on-surface-variant" />
      <input
        ref={input}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onClose();
        }}
        onBlur={() => {
          if (!value.trim()) onClose();
        }}
        placeholder={placeholder}
        aria-label="Buscar"
        className="min-w-0 flex-1 bg-transparent text-body text-on-surface outline-none placeholder:text-subtle"
      />
      <button
        type="button"
        aria-label="Fechar busca"
        onMouseDown={(event) => event.preventDefault()}
        onClick={onClose}
        className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-on-surface-variant hover:bg-surface-container-highest hover:text-on-surface"
      >
        <Icon name="close" size={18} />
      </button>
    </form>
  );
}

/** "Categorias" como nos streamings: abre a lista dos catálogos da aba, em colunas. */
function CategoryMenu({ groups, onPick }: { groups: Array<{ label: string; items: CatalogRow[] }>; onPick: (catalog: CatalogRow) => void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const filled = groups.filter((group) => group.items.length > 0);
  useEffect(() => {
    if (!open) return undefined;
    const outside = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  if (filled.length === 0) return null;
  return (
    <div ref={root} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((value) => !value)}
        className={`flex items-center gap-1 rounded-full border px-4 py-2 text-label font-semibold transition-colors duration-quick ${open ? 'border-on-surface text-on-surface' : 'border-line text-on-surface-variant hover:border-line-strong hover:text-on-surface'}`}
      >
        Categorias
        <Icon name="expand_more" size={16} className={`transition-transform duration-200 ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div role="menu" className="absolute left-0 top-full z-30 mt-2 max-h-[60vh] w-[min(40rem,85vw)] animate-pop-in overflow-auto rounded-2xl border border-line bg-surface-container/95 p-4 shadow-modal backdrop-blur-xl">
          {filled.map((group) => (
            <div key={group.label} className="mb-3 last:mb-0">
              {filled.length > 1 && <p className="mb-2 px-2 text-caption font-semibold uppercase tracking-wide text-subtle">{group.label}</p>}
              <div className="grid grid-cols-2 gap-x-2 sm:grid-cols-3">
                {group.items.map((catalog) => (
                  <button
                    key={catalog.key}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setOpen(false);
                      onPick(catalog);
                    }}
                    className="truncate rounded-lg px-2 py-2 text-left text-label text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface"
                    title={catalog.name}
                  >
                    {catalog.name}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
