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

interface TurnCredentialsPayload {
  username?: string;
  password?: string;
  credential?: string;
  urls?: string | string[];
  iceServers?: RTCIceServer[];
}

function turnFromCredentials(body: TurnCredentialsPayload): RTCIceServer | null {
  const user = body.username?.trim();
  const secret = (body.credential ?? body.password)?.trim();
  if (!user || !secret) return null;
  const urls = body.urls;
  if (urls) {
    const list = Array.isArray(urls) ? urls : [urls];
    const normalized = list.map((item) => item.trim()).filter(Boolean);
    if (normalized.length > 0) return { urls: normalized, username: user, credential: secret };
  }
  if (body.iceServers?.length === 1) {
    const server = body.iceServers[0];
    if (server.username && server.credential) return server;
    if (server.urls) return { urls: server.urls, username: user, credential: secret };
  }
  return null;
}

async function fetchTurnCredentials(url: string): Promise<RTCIceServer | null> {
  try {
    const response = await fetch(url, { credentials: 'omit' });
    if (!response.ok) return null;
    const body = (await response.json()) as TurnCredentialsPayload;
    return turnFromCredentials(body);
  } catch {
    return null;
  }
}

let cachedIceServers: RTCIceServer[] | null = null;
let iceLoad: Promise<RTCIceServer[]> | null = null;

/** STUN de imediato; TURN entra quando as credenciais em env ou na API estiverem prontas. */
export async function ensureIceServers(): Promise<RTCIceServer[]> {
  if (cachedIceServers) return cachedIceServers;
  if (!iceLoad) {
    iceLoad = (async () => {
      const servers = await resolveIceServers();
      cachedIceServers = servers;
      return servers;
    })();
  }
  return iceLoad;
}

export async function resolveIceServers(): Promise<RTCIceServer[]> {
  const env = readTurnEnv();
  const url = env.url?.trim();
  const user = env.user?.trim();
  const password = env.password?.trim();
  const credentialsUrl = import.meta.env.VITE_TURN_CREDENTIALS_URL?.trim();

  if (url && user && password) {
    return [...STUN, { urls: turnServerUrls(url, env.transport), username: user, credential: password }];
  }

  if (credentialsUrl) {
    const fetched = await fetchTurnCredentials(credentialsUrl);
    if (fetched) return [...STUN, fetched];
  }

  // O relay público openrelayproject responde 400. Sem credencial válida, só STUN.
  return [...STUN];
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

export function readTurnEnv(): TurnEnv {
  return {
    url: import.meta.env.VITE_TURN_URL,
    user: import.meta.env.VITE_TURN_USER,
    password: import.meta.env.VITE_TURN_PASSWORD,
    transport: import.meta.env.VITE_TURN_TRANSPORT,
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
