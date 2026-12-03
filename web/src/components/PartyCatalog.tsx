import { useEffect, useState } from 'react';
import {
  PARTY_PLUGINS,
  findPlugin,
  loadInstalledPlugins,
  saveInstalledPlugins,
  type PartyPlugin,
  type PluginItem,
} from '../lib/party/plugins';
import Button from './ui/Button';

interface PartyCatalogProps {
  /** Plugins que a sala ativou: entram nos plugins deste PC. */
  sharedPlugins: string[];
  onSharePlugin: (pluginId: string) => void;
  onPickUrl: (url: string, title?: string) => void;
}

function PluginResults({ plugin, onPickUrl }: { plugin: PartyPlugin; onPickUrl: PartyCatalogProps['onPickUrl'] }) {
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<PluginItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [resolving, setResolving] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const timer = window.setTimeout(() => {
      plugin
        .search(query)
        .then((found) => {
          if (!cancelled) setItems(found);
        })
        .catch((reason: unknown) => {
          if (!cancelled) setError(reason instanceof Error ? reason.message : 'Falha na busca.');
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, query ? 400 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [plugin, query]);

  const pick = async (item: PluginItem) => {
    setResolving(item.id);
    setError(null);
    try {
      const source = await plugin.resolve(item);
      onPickUrl(source.url, source.title);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não consegui abrir esse filme.');
    } finally {
      setResolving(null);
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <input
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder={`Buscar em ${plugin.name}`}
        aria-label={`Buscar em ${plugin.name}`}
        className="h-9 rounded-lg border border-line bg-surface-container px-3 text-body text-on-surface placeholder:text-subtle"
      />
      <ul className="max-h-56 overflow-auto rounded-lg border border-line bg-surface-container">
        {loading && <li className="px-3 py-2 text-label text-on-surface-variant">Buscando…</li>}
        {!loading && items.length === 0 && !error && (
          <li className="px-3 py-2 text-label text-on-surface-variant">Nada encontrado.</li>
        )}
        {items.map((item) => (
          <li key={item.id} className="flex items-center justify-between gap-3 border-b border-line px-3 py-2 last:border-b-0">
            <span className="min-w-0 truncate text-body text-on-surface" title={item.title}>
              {item.title}
              {item.year ? <span className="text-on-surface-variant"> · {item.year}</span> : null}
            </span>
            <Button size="sm" variant="secondary" disabled={resolving !== null} onClick={() => void pick(item)}>
              {resolving === item.id ? 'Abrindo…' : 'Assistir'}
            </Button>
          </li>
        ))}
      </ul>
      {error && <p role="alert" className="text-label text-red-200">{error}</p>}
    </div>
  );
}

/** Catálogo vindo dos plugins ativos. Ativar um plugin vale para a sala toda. */
export default function PartyCatalog({ sharedPlugins, onSharePlugin, onPickUrl }: PartyCatalogProps) {
  const [installed, setInstalled] = useState<string[]>(() => loadInstalledPlugins());

  // O que a sala ativou fica guardado neste PC.
  useEffect(() => {
    const missing = sharedPlugins.filter((id) => findPlugin(id) && !installed.includes(id));
    if (missing.length === 0) return;
    const next = [...installed, ...missing];
    setInstalled(next);
    saveInstalledPlugins(next);
  }, [sharedPlugins, installed]);

  const activate = (id: string) => {
    const next = installed.includes(id) ? installed : [...installed, id];
    setInstalled(next);
    saveInstalledPlugins(next);
    onSharePlugin(id);
  };

  const remove = (id: string) => {
    const next = installed.filter((item) => item !== id);
    setInstalled(next);
    saveInstalledPlugins(next);
  };

  const active = PARTY_PLUGINS.filter((plugin) => installed.includes(plugin.id));
  const available = PARTY_PLUGINS.filter((plugin) => !installed.includes(plugin.id));

  return (
    <div className="mt-3 flex flex-col gap-4">
      {active.map((plugin) => (
        <section key={plugin.id} className="flex flex-col gap-2">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-body font-semibold text-on-surface">{plugin.name}</p>
              <p className="text-caption text-subtle">{plugin.description}</p>
            </div>
            <Button size="sm" variant="ghost" onClick={() => remove(plugin.id)}>Remover daqui</Button>
          </div>
          <PluginResults plugin={plugin} onPickUrl={onPickUrl} />
        </section>
      ))}

      {available.length > 0 && (
        <section className="flex flex-col gap-2">
          <p className="text-label font-semibold text-on-surface-variant">Plugins disponíveis</p>
          {available.map((plugin) => (
            <div key={plugin.id} className="flex items-start justify-between gap-3 rounded-lg border border-line bg-surface-container px-3 py-2">
              <div className="min-w-0">
                <p className="text-body font-semibold text-on-surface">{plugin.name}</p>
                <p className="text-caption text-subtle">{plugin.description}</p>
              </div>
              <Button size="sm" variant="primary" onClick={() => activate(plugin.id)}>Ativar para a sala</Button>
            </div>
          ))}
          <p className="text-caption text-subtle">
            Ativar compartilha o plugin com todos na sala; cada pessoa guarda no próprio computador e pode remover quando quiser.
          </p>
        </section>
      )}
    </div>
  );
}
