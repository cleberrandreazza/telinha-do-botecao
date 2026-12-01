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

const PUBLIC_TURN: RTCIceServer[] = [
  { urls: 'turn:a.relay.metered.ca:80', username: 'openrelayproject', credential: 'openrelayproject' },
  { urls: 'turn:a.relay.metered.ca:443', username: 'openrelayproject', credential: 'openrelayproject' },
  { urls: 'turn:a.relay.metered.ca:443?transport=tcp', username: 'openrelayproject', credential: 'openrelayproject' },
];

/** `turn:` e `turns:` como o navegador espera. Uma URL já completa passa inteira. */
export function turnServerUrls(url: string, transport?: string): string[] {
  const trimmed = url.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('turn:') || trimmed.startsWith('turns:')) return [trimmed];
  const mode = (transport ?? 'udp').trim().toLowerCase();
  if (mode === 'tls') return [`turns:${trimmed}:443`];
  if (mode === 'tcp') return [`turn:${trimmed}:443?transport=tcp`];
  return [`turn:${trimmed}:3478`];
}

export function iceServersFromEnv(env: TurnEnv): RTCIceServer[] {
  const url = env.url?.trim();
  const user = env.user?.trim();
  const password = env.password?.trim();
  if (!url || !user || !password) return [...STUN, ...PUBLIC_TURN];
  return [...STUN, { urls: turnServerUrls(url, env.transport), username: user, credential: password }];
}

export function readTurnEnv(): TurnEnv {
  return {
    url: import.meta.env.VITE_TURN_URL,
    user: import.meta.env.VITE_TURN_USER,
    password: import.meta.env.VITE_TURN_PASSWORD,
    transport: import.meta.env.VITE_TURN_TRANSPORT,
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
