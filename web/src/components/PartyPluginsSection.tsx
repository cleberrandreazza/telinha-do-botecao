import { useState } from 'react';
import {
  fetchManifest,
  loadInstalledPlugins,
  pluginKey,
  pluginTitle,
  saveInstalledPlugins,
  withStremioConfig,
  type InstalledPlugin,
} from '../lib/party/plugins';
import { partyClearTorrentCache, partyOpenTorrentDir, partyPickTorrentDir } from '../lib/party/partyLocal';
import { clearContinueWatching } from '../lib/party/continueWatching';
import { loadPartyTorrentSettings, savePartyTorrentSettings, type PartyTorrentSettings } from '../lib/party/torrentSettings';
import type { StremioInstalled } from '../lib/party/stremio/types';
import { isTauriDesktop } from '../lib/utils';
import Button from './ui/Button';
import { switchKnobClass, switchTrackClass } from './ui/switchStyles';

function isStremio(plugin: InstalledPlugin): plugin is StremioInstalled {
  return plugin.kind === 'stremio';
}

/** Configurações > Watch party: plugins de catálogo instalados neste computador. */
export default function PartyPluginsSection() {
  const [installed, setInstalled] = useState<InstalledPlugin[]>(() => loadInstalledPlugins());
  const [manifestUrl, setManifestUrl] = useState('');
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [torrent, setTorrent] = useState<PartyTorrentSettings>(() => loadPartyTorrentSettings());
  const [pickingDir, setPickingDir] = useState(false);
  const [openingDir, setOpeningDir] = useState(false);
  const [clearingCache, setClearingCache] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const desktop = isTauriDesktop();
  const [pending, setPending] = useState<StremioInstalled | null>(null);
  const [configValues, setConfigValues] = useState<Record<string, string>>({});

  const persist = (next: InstalledPlugin[]) => {
    setInstalled(next);
    saveInstalledPlugins(next);
  };

  const openConfig = (plugin: StremioInstalled) => {
    setPending(plugin);
    setConfigValues(plugin.config);
    setError(null);
  };

  const install = async () => {
    setInstalling(true);
    setError(null);
    try {
      const added = await fetchManifest(manifestUrl.trim());
      if (isStremio(added) && added.manifest.config.length > 0) {
        openConfig(added);
        return;
      }
      persist([...installed.filter((plugin) => pluginKey(plugin) !== pluginKey(added)), added]);
      setManifestUrl('');
      setPending(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não consegui instalar.');
    } finally {
      setInstalling(false);
    }
  };

  const confirmConfig = () => {
    if (!pending) return;
    setError(null);
    try {
      const next = withStremioConfig(pending, configValues);
      persist([...installed.filter((plugin) => pluginKey(plugin) !== pluginKey(next)), next]);
      setPending(null);
      setManifestUrl('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não consegui salvar a configuração.');
    }
  };

  const updateTorrent = (next: PartyTorrentSettings) => {
    setTorrent(next);
    savePartyTorrentSettings(next);
  };

  const chooseTorrentDir = async () => {
    setPickingDir(true);
    setError(null);
    setNotice(null);
    setConfirmClear(false);
    try {
      const picked = await partyPickTorrentDir();
      if (picked) updateTorrent({ ...torrent, dir: picked });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não consegui escolher a pasta.');
    } finally {
      setPickingDir(false);
    }
  };

  const openTorrentDir = async () => {
    setOpeningDir(true);
    setError(null);
    setNotice(null);
    setConfirmClear(false);
    try {
      await partyOpenTorrentDir(torrent.dir);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não consegui abrir a pasta.');
    } finally {
      setOpeningDir(false);
    }
  };

  const clearTorrentCache = async () => {
    setClearingCache(true);
    setError(null);
    setNotice(null);
    try {
      clearContinueWatching();
      await partyClearTorrentCache();
      setNotice('Cache apagado, inclusive a lista Continuar assistindo. A pasta escolhida não foi mexida.');
      setConfirmClear(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não consegui limpar o cache.');
    } finally {
      setClearingCache(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
    <div data-setting="party-torrents" className="flex flex-col gap-3 rounded-xl border border-outline-variant/30 bg-surface-container/60 p-3">
      <div className="flex flex-col gap-1">
        <p className="text-body font-medium text-on-surface">Pasta dos torrents</p>
        <p className="text-caption text-on-surface-variant">
          {desktop
            ? 'Os arquivos baixados pelo BitTorrent ficam nesta pasta. Sem escolha, o app usa a pasta de cache.'
            : 'O torrent só é baixado no aplicativo para Windows. A pasta e esta opção valem lá.'}
        </p>
      </div>
      <p className="truncate text-label text-on-surface" title={torrent.dir || 'Pasta do aplicativo'}>
        {torrent.dir || 'Pasta do aplicativo'}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" size="sm" disabled={!desktop || pickingDir} onClick={() => void chooseTorrentDir()}>
          {pickingDir ? 'Abrindo…' : 'Escolher pasta'}
        </Button>
        <Button variant="ghost" size="sm" disabled={!desktop || openingDir} onClick={() => void openTorrentDir()}>
          {openingDir ? 'Abrindo…' : 'Abrir pasta'}
        </Button>
        {confirmClear ? (
          <Button variant="danger" size="sm" disabled={!desktop || clearingCache} onClick={() => void clearTorrentCache()}>
            {clearingCache ? 'Apagando…' : 'Apagar cache'}
          </Button>
        ) : (
          <Button variant="ghost" size="sm" disabled={!desktop} onClick={() => { setError(null); setNotice(null); setConfirmClear(true); }}>
            Limpar cache
          </Button>
        )}
        {torrent.dir && (
          <Button variant="ghost" size="sm" onClick={() => { setConfirmClear(false); updateTorrent({ ...torrent, dir: '' }); }}>
            Usar pasta do app
          </Button>
        )}
      </div>
      {notice && <p role="status" className="text-caption text-on-surface-variant">{notice}</p>}
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-body font-medium text-on-surface">Não manter o download</span>
          <span className="text-caption text-on-surface-variant">Ao sair da sessão, os arquivos dessa reprodução são apagados. Desligado, eles continuam na pasta.</span>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={!torrent.keep}
          aria-label="Não manter o download dos torrents"
          disabled={!desktop}
          onClick={() => {
            if (!desktop) return;
            updateTorrent({ ...torrent, keep: !torrent.keep });
          }}
          className={switchTrackClass(!torrent.keep)}
        >
          <span className={switchKnobClass(!torrent.keep)} />
        </button>
      </div>
    </div>
    <div data-setting="party-plugins" className="flex flex-col gap-3 rounded-xl">
      <p className="text-label text-on-surface-variant">
        Os plugins alimentam o catálogo e podem fornecer fontes de reprodução. Ao abrir um título, o Telinha consulta os addons instalados compatíveis. As instalações ficam só neste computador e não são compartilhadas com a sala.
      </p>
      <ul className="flex flex-col gap-2">
        {installed.map((item) => {
          const key = pluginKey(item);
          const title = pluginTitle(item);
          const detail = item.kind === 'builtin'
            ? 'Incluído no app. Filmes de domínio público.'
            : item.kind === 'stremio'
              ? configSummary(item) || item.manifest.description || item.url
              : item.manifest.description || item.url;
          return (
            <li key={key} className="flex items-center gap-3 rounded-xl border border-outline-variant/30 bg-surface-container/60 p-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-body font-medium text-on-surface">{title}</p>
                <p className="truncate text-caption text-on-surface-variant">{detail}</p>
              </div>
              {isStremio(item) && item.manifest.config.length > 0 && (
                <Button variant="ghost" size="sm" onClick={() => openConfig(item)}>
                  Configurar
                </Button>
              )}
              <Button variant="ghost" size="sm" aria-label={`Remover ${title}`} onClick={() => persist(installed.filter((plugin) => pluginKey(plugin) !== key))}>
                Remover
              </Button>
            </li>
          );
        })}
      </ul>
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
      <p className="text-caption text-subtle">Aceita o catálogo do Telinha (schema 1) ou um manifest de addon Stremio.</p>
      {pending && (
        <form
          className="flex flex-col gap-3 rounded-xl border border-outline-variant/30 bg-surface-container/60 p-3"
          onSubmit={(event) => {
            event.preventDefault();
            confirmConfig();
          }}
        >
          <p className="text-body font-medium text-on-surface">Configuração de {pending.manifest.name}</p>
          {pending.manifest.config.map((field) => (
            <label key={field.key} className="flex flex-col gap-1">
              <span className="text-label text-on-surface-variant">
                {field.title || field.key}
                {field.required ? ' (obrigatório)' : ''}
              </span>
              {field.type === 'checkbox' ? (
                <input
                  type="checkbox"
                  checked={configValues[field.key] === 'true'}
                  onChange={(event) => setConfigValues((prev) => ({ ...prev, [field.key]: event.target.checked ? 'true' : 'false' }))}
                />
              ) : field.options?.length ? (
                <select
                  value={configValues[field.key] ?? ''}
                  onChange={(event) => setConfigValues((prev) => ({ ...prev, [field.key]: event.target.value }))}
                  className="h-9 rounded-lg border border-surface-container-high bg-surface-container px-3 text-body text-on-surface"
                >
                  <option value="">Escolher</option>
                  {field.options.map((option) => (
                    <option key={option} value={option}>{option}</option>
                  ))}
                </select>
              ) : (
                <input
                  type={field.type === 'password' ? 'password' : 'text'}
                  value={configValues[field.key] ?? ''}
                  required={field.required}
                  aria-label={field.title || field.key}
                  onChange={(event) => setConfigValues((prev) => ({ ...prev, [field.key]: event.target.value }))}
                  className="h-9 rounded-lg border border-surface-container-high bg-surface-container px-3 text-body text-on-surface"
                />
              )}
            </label>
          ))}
          <div className="flex gap-2">
            <Button type="submit" variant="primary">Salvar addon</Button>
            <Button type="button" variant="ghost" onClick={() => setPending(null)}>Cancelar</Button>
          </div>
        </form>
      )}
      {error && <p role="alert" className="text-label text-red-200">{error}</p>}
    </div>
    </div>
  );
}

function configSummary(plugin: StremioInstalled): string {
  const parts = plugin.manifest.config
    .map((field) => {
      const value = plugin.config[field.key];
      return value ? `${field.title || field.key}: ${value}` : '';
    })
    .filter(Boolean);
  return parts.join(' · ');
}
