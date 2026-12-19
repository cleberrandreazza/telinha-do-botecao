/**
 * Separa o tipo da fonte do jeito de tocá-la.
 * O relógio da sala não entra aqui: play, pausa e seek continuam no player.
 */

export type IpClass = 'public' | 'local' | 'forbidden';

export type StreamOpen =
  | { action: 'error'; message: string }
  | { action: 'direct'; src: string }
  | { action: 'gateway'; allowLocal: boolean };

export type HlsFailure = 'network' | 'media' | 'mux' | 'other';

export const HLS_LIVE_MESSAGE = 'Esse HLS é ao vivo. Nesta fase a sala só sincroniza HLS gravado (VOD).';
export const HLS_UNSUPPORTED_MESSAGE = 'Este navegador não reproduz HLS.';

const LOCAL_MESSAGE = 'Essa fonte aponta para a rede local. O app não busca esse endereço.';
const FORBIDDEN_MESSAGE = 'Esse endereço não pode ser buscado.';
const CREDENTIAL_MESSAGE = 'A URL não pode trazer usuário ou senha.';

export function isHlsUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}`.toLowerCase().includes('.m3u8');
  } catch {
    return false;
  }
}

export function isConsciousLocalUrl(url: string): boolean {
  try {
    return classifyHost(new URL(url).hostname) === 'local';
  } catch {
    return false;
  }
}

/** IP literal ou nome de metadata. Nome comum fica para o DNS de quem for buscar. */
export function classifyHost(host: string): IpClass | 'name' {
  const bare = host.replace(/^\[|\]$/g, '').trim().toLowerCase();
  if (!bare || isMetadataName(bare)) return 'forbidden';
  const ip = classifyLiteral(bare);
  return ip ?? 'name';
}

export function vetPlaybackUrl(url: string, allowLocal: boolean): { ok: true } | { ok: false; message: string } {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return { ok: false, message: 'Esse link não parece válido.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, message: 'A URL da fonte não é http(s).' };
  }
  if (parsed.username || parsed.password) return { ok: false, message: CREDENTIAL_MESSAGE };
  const kind = classifyHost(parsed.hostname);
  if (kind === 'forbidden') return { ok: false, message: FORBIDDEN_MESSAGE };
  if (kind === 'local' && !allowLocal) return { ok: false, message: LOCAL_MESSAGE };
  return { ok: true };
}

/**
 * HLS nunca usa o gateway de arquivo único.
 * No desktop, MP4/WebM público (ou local, se a pessoa pediu) passa pelo gateway.
 * Na web, o próprio `<video>` busca o arquivo.
 */
export function planStreamOpen(url: string, desktop: boolean, allowLocal: boolean): StreamOpen {
  const verdict = vetPlaybackUrl(url, allowLocal);
  if (!verdict.ok) return { action: 'error', message: verdict.message };
  if (isHlsUrl(url) || !desktop) return { action: 'direct', src: url };
  return { action: 'gateway', allowLocal };
}

export function describeHlsFailure(failure: HlsFailure, status?: number): string {
  if (failure === 'network' && status === 0) return 'O servidor do vídeo não deixa este app buscar o HLS (CORS).';
  if (failure === 'network') return 'A rede cortou o HLS.';
  if (failure === 'media' || failure === 'mux') return 'O codec desse HLS não toca neste computador.';
  return 'Não consegui abrir o HLS.';
}

/** Uma tentativa de rede e uma de mídia. O resto vira erro. */
export function hlsRecovery(failure: HlsFailure, attempts: number): 'retry-network' | 'retry-media' | 'stop' {
  if (attempts >= 1) return 'stop';
  if (failure === 'network') return 'retry-network';
  if (failure === 'media') return 'retry-media';
  return 'stop';
}

export interface BufferedMedia {
  duration: number;
  currentTime: number;
  readyState: number;
  buffered: { length: number; start(index: number): number; end(index: number): number };
}

/** Só libera o play quando já há um trecho contínuo à frente, para não começar em solavancos. */
export function mediaBuffered(video: BufferedMedia, cushion = 2): boolean {
  if (video.readyState < 2 || !Number.isFinite(video.duration) || video.duration <= 0) return false;
  // readyState 4 pode continuar refletindo o trecho anterior logo após um seek.
  // Só confiamos nele se o buffer atual cobrir a posição pedida. Alguns WebViews
  // não expõem ranges para certos contêineres; nesse caso preservamos o fallback.
  if (video.buffered.length === 0) return video.readyState >= 4;
  let ahead = 0;
  for (let index = 0; index < video.buffered.length; index += 1) {
    const start = video.buffered.start(index);
    const end = video.buffered.end(index);
    if (start - 0.05 <= video.currentTime && end >= video.currentTime) ahead = Math.max(ahead, end - video.currentTime);
  }
  if (ahead <= 0) return false;
  if (video.readyState >= 4) return true;
  const tail = Math.max(0, video.duration - video.currentTime);
  return ahead >= Math.min(cushion, Math.max(tail, 0.2));
}

export function filePlaybackError(code: number | null | undefined): string {
  if (code === 4) return 'Este formato não toca aqui. Prefira MP4 (H.264/AAC), WebM ou HLS.';
  if (code === 2) return 'A rede cortou o vídeo.';
  return 'Não consegui carregar o vídeo.';
}

function isMetadataName(host: string): boolean {
  const name = host.replace(/\.$/, '');
  return name === 'metadata.google.internal'
    || name === 'metadata.google.com'
    || name === 'metadata'
    || name === 'instance-data'
    || name === 'instance-data.ec2.internal'
    || name.endsWith('.metadata.google.internal');
}

function classifyLiteral(literal: string): IpClass | null {
  if (literal.includes('.')) {
    const mapped = literal.includes(':') ? literal.slice(literal.lastIndexOf(':') + 1) : literal;
    return classifyV4(mapped);
  }
  if (!literal.includes(':')) return null;
  if (literal === '::1' || literal === '0:0:0:0:0:0:0:1') return 'local';
  if (/^fe[89ab]/.test(literal)) return 'forbidden';
  if (literal === 'fd00:ec2::254') return 'forbidden';
  if (literal.startsWith('fc') || literal.startsWith('fd')) return 'local';
  return 'public';
}

function classifyV4(literal: string): IpClass | null {
  const parts = literal.split('.').map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return null;
  const [a, b, c, d] = parts as [number, number, number, number];
  if (a === 127) return 'local';
  if (a === 0 || a >= 224 || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127) || (a === 100 && b === 100 && c === 100 && d === 200)) {
    return 'forbidden';
  }
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return 'local';
  return 'public';
}
