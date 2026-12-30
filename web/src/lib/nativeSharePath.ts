export type NativeFpsMode = 'auto' | '30' | '60';

/** Transmissão nativa: automático e 60 exibem 60; travado em 30 fica em 30. A captura do navegador usa o FPS pedido. */
export function frameRateForNative(
  native: boolean,
  requested: NativeFpsMode | 30 | 60,
): 30 | 60 {
  if (!native) {
    return requested === 60 || requested === '60' ? 60 : 30;
  }
  if (requested === 30 || requested === '30') return 30;
  return 60;
}

/** O que a pessoa vê. O nome do encoder fica no diagnóstico, não neste rótulo. */
export const NATIVE_SHARE_LABEL = 'Transmissão nativa ativa';
/** Reserva quando o encoder de hardware não abre: a captura do navegador (getDisplayMedia). */
export const BROWSER_SHARE_LABEL = 'Captura do navegador';

/** O Rust manda este prefixo quando NVENC e Media Foundation não abrem. O app então usa a captura do navegador. */
const COMPATIBLE_PREFIX = 'modo-compativel';

export function isCompatibleFallback(message: string): boolean {
  return message.toLowerCase().includes(COMPATIBLE_PREFIX);
}

/** Pedido, entrada/saída, answer e ICE de quem assiste a live nativa. Quem o app assiste, e o relay, ficam no navegador. */
export function isNativeHostSignal(msg: { type: string; purpose?: string; linkRole?: string }): boolean {
  if (
    msg.type === 'stream-requested'
    || msg.type === 'stop-watching'
    || msg.type === 'peer-left'
    || msg.type === 'peer-joined'
    || msg.type === 'room-joined'
  ) return true;
  if (msg.type === 'answer') {
    return msg.purpose !== 'relay-fanout' && msg.purpose !== 'chat-file' && msg.purpose !== 'room-comms';
  }
  if (msg.type === 'ice-candidate') {
    return msg.linkRole !== 'relay' && msg.linkRole !== 'receiver'
      && msg.purpose !== 'chat-file' && msg.purpose !== 'room-comms';
  }
  return false;
}

/** A live nativa não tem MediaStream local, e mesmo assim a telemetria precisa dizer que está no ar. */
export function nativeHostIsBroadcasting(nativeHost: boolean, hasLocalStream: boolean): boolean {
  return nativeHost || hasLocalStream;
}

/** Peers da sala que ainda não são este app. Cada um recebe uma offer enquanto a captura nativa está ativa. */
export function peerIdsToOffer(peers: { id: string }[], selfId: string): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const peer of peers) {
    const id = peer.id.trim();
    if (!id || id === selfId || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

export function shareErrorText(cause: unknown): string {
  if (typeof cause === 'string' && cause) return cause;
  if (cause instanceof Error && cause.message) return cause.message;
  if (cause && typeof cause === 'object' && 'message' in cause) {
    const message = (cause as { message?: unknown }).message;
    if (typeof message === 'string' && message) return message;
  }
  return 'Não foi possível iniciar a captura.';
}

/** Texto da falha de encoder de hardware que pede a captura do navegador. */
export function compatibleFallbackText(message: string): string {
  const detail = message.replace(/^modo-compativel:\s*/i, '').trim().replace(/[.\s]+$/, '');
  return `${detail}. O app vai usar a captura do navegador (a mesma do site) e vai lembrar disso neste PC. Feche OBS, Discord ou gravações e atualize o driver da GPU para tentar a transmissão nativa de novo.`;
}

/** Guarda no localStorage que a transmissão nativa falhou por encoder de hardware. */
export const NATIVE_FALLBACK_STORAGE_KEY = 'telinha-fallback-navegador';

export interface NativeFallbackStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function defaultStorage(): NativeFallbackStorage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function rememberNativeFallback(reason: string, storage: NativeFallbackStorage | null = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(NATIVE_FALLBACK_STORAGE_KEY, JSON.stringify({ reason, at: Date.now() }));
  } catch { /* localStorage pode estar indisponível ou cheio */ }
}

export function readNativeFallback(storage: NativeFallbackStorage | null = defaultStorage()): string | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(NATIVE_FALLBACK_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { reason?: unknown };
    if (typeof parsed.reason !== 'string' || !parsed.reason.trim()) return null;
    return parsed.reason.trim();
  } catch {
    return null;
  }
}

export function clearNativeFallback(storage: NativeFallbackStorage | null = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.removeItem(NATIVE_FALLBACK_STORAGE_KEY);
  } catch { /* storage indisponível */ }
}