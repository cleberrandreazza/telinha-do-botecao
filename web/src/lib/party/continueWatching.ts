import type { PluginItem } from './plugins.ts';

export const CONTINUE_WATCHING_KEY = 'telinha-party-continue';
export const CONTINUE_WATCHING_EVENT = 'telinha-party-continue-changed';

export interface ContinueWatchingEntry {
  pluginId: string;
  pluginName: string;
  item: PluginItem;
  label: string;
  at: number;
}

const MAX_ENTRIES = 12;

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;

function safeStorage(): Store {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function loadContinueWatching(storage: Store = safeStorage()): ContinueWatchingEntry[] {
  try {
    const raw = storage?.getItem(CONTINUE_WATCHING_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isEntry).slice(0, MAX_ENTRIES);
  } catch {
    return [];
  }
}

export function rememberContinueWatching(
  plugin: { id: string; name: string },
  item: PluginItem,
  label: string,
  storage: Store = safeStorage(),
  now = Date.now(),
): ContinueWatchingEntry[] {
  const next: ContinueWatchingEntry = {
    pluginId: plugin.id,
    pluginName: plugin.name,
    item,
    label: label.trim() || item.title,
    at: now,
  };
  const kept = loadContinueWatching(storage).filter((entry) => !(entry.pluginId === plugin.id && entry.item.id === item.id));
  const entries = [next, ...kept].slice(0, MAX_ENTRIES);
  try {
    storage?.setItem(CONTINUE_WATCHING_KEY, JSON.stringify(entries));
  } catch {
    // Sem espaço no navegador, a fileira simplesmente não aparece.
  }
  return entries;
}

/** Apaga a fileira salva neste computador. */
export function clearContinueWatching(storage: Store = safeStorage()): void {
  try {
    storage?.removeItem(CONTINUE_WATCHING_KEY);
  } catch {
    // O navegador pode bloquear o storage. A fileira continua como estava.
  }
  if (typeof window !== 'undefined' && storage === safeStorage()) {
    window.dispatchEvent(new Event(CONTINUE_WATCHING_EVENT));
  }
}

function isEntry(value: unknown): value is ContinueWatchingEntry {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Partial<ContinueWatchingEntry>;
  return Boolean(entry.pluginId && entry.item && typeof entry.item === 'object' && entry.item.id && entry.item.title && entry.label);
}
