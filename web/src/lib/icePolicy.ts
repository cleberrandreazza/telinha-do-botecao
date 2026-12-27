export interface TurnEnv {
  url?: string;
  user?: string;
  password?: string;
  transport?: string;
}

const STUN: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

/** `turn:` e `turns:` como o navegador espera. Uma URL já completa passa inteira. */
export function turnServerUrls(url: string, transport?: string): string[] {
  const trimmed = url.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('turn:') || trimmed.startsWith('turns:')) return [trimmed];
  const mode = (transport ?? 'udp').trim().toLowerCase();
  if (mode === 'tls') return [`turns:${trimmed}:443`];
  if (mode === 'tcp') return [`turn:${trimmed}:443?transport=tcp`];
  return [`turn:${trimmed}:3478`, `turn:${trimmed}:443?transport=tcp`];
}

import { getSignalingHttpOrigin } from './utils.ts';

const TURN_SUCCESS_MS = 6 * 60 * 60 * 1000;
const TURN_RETRY_MS = 60 * 1000;
const TURN_FETCH_MS = 3000;

/** Só teste: relógio, fetch e URL de credenciais podem ser trocados. */
export const iceTestHooks: {
  now: () => number;
  fetch: typeof fetch;
  credentialsUrl: () => string;
} = {
  now: () => Date.now(),
  fetch: (...args) => globalThis.fetch(...args),
  credentialsUrl: () => resolveCredentialsUrl(),
};

function resolveCredentialsUrl(): string {
  const explicit = readViteEnv().VITE_TURN_CREDENTIALS_URL?.trim();
  if (explicit) return explicit;
  return `${getSignalingHttpOrigin()}/api/turn/credentials`;
}

/** Só `turn:`/`turns:` com usuário e senha entram. O resto da resposta é ignorado. */
export function turnServersFromPayload(body: unknown): RTCIceServer[] {
  if (!body || typeof body !== 'object') return [];
  const record = body as Record<string, unknown>;
  const items: unknown[] = Array.isArray(record.iceServers) ? record.iceServers : [record];
  const servers: RTCIceServer[] = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    const username = typeof entry.username === 'string' ? entry.username.trim() : '';
    const credentialRaw = entry.credential ?? entry.password;
    const credential = typeof credentialRaw === 'string' ? credentialRaw.trim() : '';
    if (!username || !credential) continue;
    const list = Array.isArray(entry.urls) ? entry.urls : [entry.urls];
    const urls = list
      .filter((url): url is string => typeof url === 'string')
      .map((url) => url.trim())
      .filter((url) => url.startsWith('turn:') || url.startsWith('turns:'));
    if (urls.length > 0) servers.push({ urls, username, credential });
  }
  return servers;
}

async function fetchTurnServers(): Promise<RTCIceServer[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TURN_FETCH_MS);
  try {
    const response = await iceTestHooks.fetch(iceTestHooks.credentialsUrl(), {
      credentials: 'omit',
      signal: controller.signal,
    });
    if (!response.ok) return [];
    return turnServersFromPayload(await response.json());
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

let cachedTurn: { servers: RTCIceServer[]; at: number } | null = null;
let failedAt: number | null = null;
let iceLoad: Promise<RTCIceServer[]> | null = null;

/** Só para teste: esquece o cache e a falha anterior. */
export function resetIceCacheForTests() {
  cachedTurn = null;
  failedAt = null;
  iceLoad = null;
}

/**
 * STUN de imediato; TURN entra quando as credenciais em env ou na API estiverem prontas.
 * Sucesso fica 6 h em cache; falha tenta de novo só depois de 60 s. Nunca lança.
 */
export async function ensureIceServers(): Promise<RTCIceServer[]> {
  const env = readTurnEnv();
  if (envComplete(env)) return iceServersFromEnv(env);
  const now = iceTestHooks.now();
  if (cachedTurn && now - cachedTurn.at < TURN_SUCCESS_MS) return [...STUN, ...cachedTurn.servers];
  if (failedAt !== null && now - failedAt < TURN_RETRY_MS) return [...STUN];
  if (!iceLoad) {
    iceLoad = fetchTurnServers()
      .then((servers) => {
        if (servers.length > 0) {
          cachedTurn = { servers, at: iceTestHooks.now() };
          failedAt = null;
          return [...STUN, ...servers];
        }
        failedAt = iceTestHooks.now();
        return [...STUN];
      })
      .finally(() => {
        iceLoad = null;
      });
  }
  return iceLoad;
}

/** Só env, sem rede. Partes que usam o relay só quando o próprio site o configurou. */
export function directIceServers(): RTCIceServer[] {
  return iceServersFromEnv(readTurnEnv());
}

function envComplete(env: TurnEnv): boolean {
  return Boolean(env.url?.trim() && env.user?.trim() && env.password?.trim());
}

export function iceServersFromEnv(env: TurnEnv): RTCIceServer[] {
  const url = env.url?.trim();
  const user = env.user?.trim();
  const password = env.password?.trim();
  if (!url || !user || !password) return [...STUN];
  return [...STUN, { urls: turnServerUrls(url, env.transport), username: user, credential: password }];
}

/** Candidatos repetidos ficam de fora. A ordem da primeira vez é a que vale. */
export function uniqueIceCandidates<T extends { candidate?: string }>(candidates: T[]): T[] {
  const seen = new Set<string>();
  const unique: T[] = [];
  for (const candidate of candidates) {
    const line = candidate.candidate ?? '';
    if (!line || seen.has(line)) continue;
    seen.add(line);
    unique.push(candidate);
  }
  return unique;
}

function readViteEnv(): Record<string, string | undefined> {
  return (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env ?? {};
}

export function readTurnEnv(): TurnEnv {
  const env = readViteEnv();
  return {
    url: env.VITE_TURN_URL,
    user: env.VITE_TURN_USER,
    password: env.VITE_TURN_PASSWORD,
    transport: env.VITE_TURN_TRANSPORT,
  };
}

export function peerRtcConfiguration(iceServers: RTCIceServer[], forceRelay = false): RTCConfiguration {
  return {
    iceServers,
    iceTransportPolicy: iceTransportPolicy(forceRelay),
  };
}

/** O candidato que chega antes da offer aplicada não pode ser descartado. */
export function shouldHoldIceCandidate(hasConnection: boolean, hasRemoteDescription: boolean): boolean {
  return !hasConnection || !hasRemoteDescription;
}

/** Só teste. `window.__telinhaForceRelay = true` ou localStorage `telinha-force-relay=1`. */
export function iceTransportPolicy(forceRelay = false): RTCIceTransportPolicy {
  if (forceRelay) return 'relay';
  if (typeof window === 'undefined') return 'all';
  const hooked = (window as Window & { __telinhaForceRelay?: boolean }).__telinhaForceRelay === true;
  let stored = false;
  try {
    stored = window.localStorage.getItem('telinha-force-relay') === '1';
  } catch {
    stored = false;
  }
  return hooked || stored ? 'relay' : 'all';
}
