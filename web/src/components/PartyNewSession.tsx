import { useEffect, useRef, useState } from 'react';
import { formatWarning } from '../lib/party/partyFormats';
import {
  fetchManifest,
  loadInstalledPlugins,
  pluginKey,
  saveInstalledPlugins,
  toPlugin,
  type InstalledPlugin,
  type PartyPlugin,
  type PluginItem,
} from '../lib/party/plugins';
import Button from './ui/Button';

interface PartyNewSessionProps {
  onBack: () => void;
  onPickFile: (file: File) => void;
  onPickUrl: (url: string, title?: string) => void;
  onOpenItem: (plugin: PartyPlugin, item: PluginItem) => void;
  error?: string | null;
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

/** Nova sessão: arquivo, link ou catálogo dos plugins que a pessoa instalou. */
export default function PartyNewSession({ onBack, onPickFile, onPickUrl, onOpenItem, error = null }: PartyNewSessionProps) {
  const [installed, setInstalled] = useState<InstalledPlugin[]>(() => loadInstalledPlugins());
  const [activeKey, setActiveKey] = useState<string>(() => pluginKey(loadInstalledPlugins()[0] ?? { kind: 'builtin', id: 'archive-org' }));
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<PluginItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [picked, setPicked] = useState<File | null>(null);
  const [showLink, setShowLink] = useState(false);
  const [url, setUrl] = useState('');
  const [showInstall, setShowInstall] = useState(false);
  const [manifestUrl, setManifestUrl] = useState('');
  const [installing, setInstalling] = useState(false);
  const [installError, setInstallError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const activeInstalled = installed.find((plugin) => pluginKey(plugin) === activeKey) ?? installed[0] ?? null;
  const plugin = activeInstalled ? toPlugin(activeInstalled) : null;

  useEffect(() => {
    if (!plugin) {
      setItems([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setSearchError(null);
    const timer = window.setTimeout(() => {
      plugin
        .search(query)
        .then((found) => {
          if (!cancelled) setItems(found);
        })
        .catch((reason: unknown) => {
          if (!cancelled) {
            setItems([]);
            setSearchError(reason instanceof Error ? reason.message : 'Falha na busca.');
          }
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, query ? 400 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey, query, installed]);

  const persist = (next: InstalledPlugin[]) => {
    setInstalled(next);
    saveInstalledPlugins(next);
  };

  const install = async () => {
    setInstalling(true);
    setInstallError(null);
    try {
      const added = await fetchManifest(manifestUrl.trim());
      const next = [...installed.filter((p) => pluginKey(p) !== pluginKey(added)), added];
      persist(next);
      setActiveKey(pluginKey(added));
      setManifestUrl('');
      setShowInstall(false);
    } catch (reason) {
      setInstallError(reason instanceof Error ? reason.message : 'Não consegui instalar.');
    } finally {
      setInstalling(false);
    }
  };

  const remove = (key: string) => {
    const next = installed.filter((p) => pluginKey(p) !== key);
    persist(next);
    if (activeKey === key) setActiveKey(next[0] ? pluginKey(next[0]) : '');
  };

  const warning = picked ? formatWarning(picked.name) : null;
  const input = 'h-9 rounded-lg border border-line bg-surface-container px-3 text-body text-on-surface placeholder:text-subtle';

  return (
    <div className="flex h-full w-full flex-col overflow-auto px-6 pb-6 pt-8 md:px-10">
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={onBack} className="text-label text-on-surface-variant hover:text-on-surface">
          ← Sessões
        </button>
        <h1 className="text-title font-semibold text-on-surface">Nova sessão</h1>
        <div className="flex-1" />
        <Button variant="secondary" onClick={() => inputRef.current?.click()}>Arquivo do computador</Button>
        <Button variant="secondary" onClick={() => setShowLink((value) => !value)}>Colar link</Button>
        <input
          ref={inputRef}
          type="file"
          accept={ACCEPT}
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) setPicked(file);
            event.target.value = '';
          }}
        />
      </div>

      {picked && (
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
            placeholder="https://…/filme.mp4 (link direto de MP4 ou WebM)"
            aria-label="Link direto do vídeo"
            className={`${input} min-w-0 flex-1`}
          />
          <Button type="submit" variant="primary" disabled={!url.trim()}>Começar sessão</Button>
        </form>
      )}

      {error && (
        <p role="alert" className="mt-3 rounded-lg border border-red-400/40 bg-red-950/50 px-3 py-2 text-label text-red-200">
          {error}
        </p>
      )}

      <div className="mt-5 flex flex-wrap items-center gap-2">
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Buscar filmes"
          aria-label="Buscar filmes"
          className={`${input} w-72`}
        />
        {installed.map((item) => {
          const key = pluginKey(item);
          const active = key === (activeInstalled && pluginKey(activeInstalled));
          const name = item.kind === 'builtin' ? 'Internet Archive' : item.manifest.name;
          return (
            <span key={key} className="inline-flex items-center">
              <button
                type="button"
                onClick={() => setActiveKey(key)}
                className={`rounded-full border px-3 py-1.5 text-label ${
                  active ? 'border-primary/40 bg-primary/15 text-primary' : 'border-line bg-surface-container-high text-on-surface-variant'
                }`}
              >
                {name}{active ? ' ✓' : ''}
              </button>
              {item.kind === 'remote' && active && (
                <button type="button" aria-label={`Remover ${name}`} className="ml-1 text-caption text-subtle hover:text-on-surface" onClick={() => remove(key)}>
                  remover
                </button>
              )}
            </span>
          );
        })}
        <button
          type="button"
          onClick={() => setShowInstall((value) => !value)}
          className="rounded-full border border-line bg-surface-container-high px-3 py-1.5 text-label text-on-surface-variant hover:text-on-surface"
        >
          ＋ Instalar plugin
        </button>
      </div>

      {showInstall && (
        <div className="mt-3 rounded-xl border border-line bg-surface-container p-3">
          <div className="flex flex-wrap gap-2">
            <input
              value={manifestUrl}
              onChange={(event) => setManifestUrl(event.target.value)}
              placeholder="https://…/manifest.json"
              aria-label="Endereço do manifest do plugin"
              className={`${input} min-w-0 flex-1`}
            />
            <Button variant="primary" disabled={!manifestUrl.trim() || installing} onClick={() => void install()}>
              {installing ? 'Instalando…' : 'Instalar'}
            </Button>
          </div>
          <p className="mt-2 text-caption text-subtle">
            O plugin segue o formato do Telinha (catálogo com links diretos de MP4 ou WebM). Fica só neste computador e não é compartilhado com a sala.
          </p>
          {installError && <p role="alert" className="mt-2 text-label text-red-200">{installError}</p>}
        </div>
      )}

      {!plugin ? (
        <p className="mt-6 text-body text-on-surface-variant">Nenhum plugin instalado. Instale um para ver filmes, ou use um arquivo ou link.</p>
      ) : (
        <>
          <h2 className="mt-6 text-callout font-semibold text-on-surface">
            {query ? `Resultados em ${plugin.name}` : `Populares em ${plugin.name}`}
          </h2>
          {searchError && <p role="alert" className="mt-2 text-label text-red-200">{searchError}</p>}
          {loading && items.length === 0 && <p className="mt-3 text-label text-on-surface-variant">Buscando…</p>}
          {!loading && !searchError && items.length === 0 && (
            <p className="mt-3 text-label text-on-surface-variant">Nada encontrado.</p>
          )}
          <ul className="mt-3 grid grid-cols-3 gap-3 sm:grid-cols-4 lg:grid-cols-6">
            {items.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => onOpenItem(plugin, item)}
                  className="block w-full text-left transition-transform duration-quick hover:scale-[1.03]"
                  title={item.title}
                >
                  <Poster item={item} className="aspect-[2/3] w-full" />
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="mt-auto pt-6 text-caption text-subtle">
        Os plugins são só seus: ficam salvos neste computador e não são compartilhados com a sala.
      </p>
    </div>
  );
}
