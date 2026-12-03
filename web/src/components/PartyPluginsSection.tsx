import { useState } from 'react';
import {
  ARCHIVE_INSTALLED,
  fetchManifest,
  loadInstalledPlugins,
  pluginKey,
  saveInstalledPlugins,
  type InstalledPlugin,
} from '../lib/party/plugins';
import Button from './ui/Button';

/** Configurações > Watch party: plugins de catálogo instalados neste computador. */
export default function PartyPluginsSection() {
  const [installed, setInstalled] = useState<InstalledPlugin[]>(() => loadInstalledPlugins());
  const [manifestUrl, setManifestUrl] = useState('');
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const persist = (next: InstalledPlugin[]) => {
    setInstalled(next);
    saveInstalledPlugins(next);
  };

  const install = async () => {
    setInstalling(true);
    setError(null);
    try {
      const added = await fetchManifest(manifestUrl.trim());
      persist([...installed.filter((p) => pluginKey(p) !== pluginKey(added)), added]);
      setManifestUrl('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não consegui instalar.');
    } finally {
      setInstalling(false);
    }
  };

  return (
    <div data-setting="party-plugins" className="flex flex-col gap-3 rounded-xl">
      <p className="text-label text-on-surface-variant">
        Os plugins alimentam o catálogo de &ldquo;Nova sessão&rdquo;. Ficam salvos só neste computador e não são compartilhados com a sala.
      </p>
      <ul className="flex flex-col gap-2">
        {installed.map((item) => {
          const key = pluginKey(item);
          const builtin = item.kind === 'builtin';
          return (
            <li key={key} className="flex items-center gap-3 rounded-xl border border-outline-variant/30 bg-surface-container/60 p-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-body font-medium text-on-surface">{builtin ? 'Internet Archive' : item.manifest.name}</p>
                <p className="truncate text-caption text-on-surface-variant">
                  {builtin ? 'Incluído no app. Filmes de domínio público.' : item.manifest.description || item.url}
                </p>
              </div>
              {(
                <Button variant="ghost" size="sm" aria-label={`Remover ${builtin ? 'Internet Archive' : item.manifest.name}`} onClick={() => persist(installed.filter((p) => pluginKey(p) !== key))}>
                  Remover
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {!installed.some((p) => p.kind === 'builtin') && (
        <div>
          <Button variant="secondary" size="sm" onClick={() => persist([ARCHIVE_INSTALLED, ...installed])}>
            Instalar Internet Archive (filmes de domínio público)
          </Button>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <input
          value={manifestUrl}
          onChange={(event) => setManifestUrl(event.target.value)}
          placeholder="https://…/manifest.json"
          aria-label="Endereço do manifest do plugin"
          className="h-9 min-w-0 flex-1 rounded-lg border border-surface-container-high bg-surface-container px-3 text-body text-on-surface placeholder:text-outline"
        />
        <Button variant="primary" disabled={!manifestUrl.trim() || installing} onClick={() => void install()}>
          {installing ? 'Instalando…' : 'Instalar plugin'}
        </Button>
      </div>
      <p className="text-caption text-subtle">Formato do Telinha: catálogo com links diretos de MP4 ou WebM.</p>
      {error && <p role="alert" className="text-label text-red-200">{error}</p>}
    </div>
  );
}
