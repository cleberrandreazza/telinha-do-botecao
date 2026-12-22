/**
 * Registro de eventos da Watch Party (entrar, abrir vídeo, erros, saltos de sincronia).
 *
 * Fica no console com o prefixo `[watch-party]`, numa fila em memória e no
 * localStorage (sobrevive a fechar o app), e entra no ZIP de diagnóstico em
 * `watch-party/eventos.json`. No console: `__telinhaPartyLog()`.
 */

export type PartyLogLevel = 'info' | 'warn' | 'error';

export interface PartyLogEntry {
  at: number;
  level: PartyLogLevel;
  event: string;
  detail?: Record<string, unknown>;
}

export const PARTY_LOG_KEY = 'telinha-party-log';
export const PARTY_LOG_MAX = 400;
const SAVE_DELAY_MS = 2_000;

/** Acrescenta e corta as mais antigas. */
export function appendPartyLog(list: readonly PartyLogEntry[], entry: PartyLogEntry, max = PARTY_LOG_MAX): PartyLogEntry[] {
  const next = [...list, entry];
  return next.length > max ? next.slice(next.length - max) : next;
}

/** Erro em texto curto (Error, string do Tauri ou objeto com `message`). */
export function partyErrorText(reason: unknown): string {
  if (reason instanceof Error) return reason.message;
  if (typeof reason === 'string') return reason;
  if (reason && typeof reason === 'object' && 'message' in reason && typeof reason.message === 'string') return reason.message;
  try {
    return JSON.stringify(reason) ?? String(reason);
  } catch {
    return String(reason);
  }
}

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function load(): PartyLogEntry[] {
  try {
    const raw = storage()?.getItem(PARTY_LOG_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as PartyLogEntry[]).slice(-PARTY_LOG_MAX) : [];
  } catch {
    return [];
  }
}

let entries: PartyLogEntry[] | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function current(): PartyLogEntry[] {
  if (!entries) entries = load();
  return entries;
}

function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      storage()?.setItem(PARTY_LOG_KEY, JSON.stringify(current()));
    } catch { /* armazenamento cheio ou indisponível: fica só em memória */ }
  }, SAVE_DELAY_MS);
}

export function partyLog(event: string, detail?: Record<string, unknown>, level: PartyLogLevel = 'info'): void {
  const entry: PartyLogEntry = detail ? { at: Date.now(), level, event, detail } : { at: Date.now(), level, event };
  entries = appendPartyLog(current(), entry);
  scheduleSave();
  const line = `[watch-party] ${event}`;
  if (level === 'error') console.error(line, detail ?? '');
  else if (level === 'warn') console.warn(line, detail ?? '');
  else console.info(line, detail ?? '');
}

export function readPartyLog(): PartyLogEntry[] {
  return [...current()];
}

if (typeof window !== 'undefined') {
  (window as Window & { __telinhaPartyLog?: () => PartyLogEntry[] }).__telinhaPartyLog = readPartyLog;
}
