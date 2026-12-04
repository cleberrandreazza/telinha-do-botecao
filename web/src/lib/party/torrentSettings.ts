const KEY = 'botecao-party-torrent';

export interface PartyTorrentSettings {
  /** Vazio usa a pasta de cache do aplicativo. */
  dir: string;
  /** Quando false, o arquivo some ao sair da sessão. */
  keep: boolean;
}

interface SettingStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function defaultPartyTorrentSettings(): PartyTorrentSettings {
  return { dir: '', keep: false };
}

export function loadPartyTorrentSettings(storage: SettingStore = localStorage): PartyTorrentSettings {
  try {
    const raw = JSON.parse(storage.getItem(KEY) ?? '');
    const dir = typeof raw?.dir === 'string' ? raw.dir.trim().slice(0, 260) : '';
    return { dir, keep: raw?.keep === true };
  } catch {
    return defaultPartyTorrentSettings();
  }
}

export function savePartyTorrentSettings(next: PartyTorrentSettings, storage: SettingStore = localStorage): void {
  const dir = next.dir.trim().slice(0, 260);
  storage.setItem(KEY, JSON.stringify({ dir, keep: next.keep === true }));
}
