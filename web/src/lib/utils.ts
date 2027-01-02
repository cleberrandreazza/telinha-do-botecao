/**
 * Deslocamento (pan) do conteúdo ampliado, em pixels.
 */
export interface PanOffset {
  x: number;
  y: number;
}

/**
 * Quanto o conteúdo ampliado pode andar em cada eixo sem deixar o quadro.
 *
 * O vídeo é ampliado a partir do centro: com zoom `z`, ele transborda
 * `(z - 1) * largura / 2` para cada lado. Esse é o pan máximo — além
 * disso a imagem sai do quadro (fica faixa preta).
 */
export function panLimit(frameWidth: number, frameHeight: number, zoom: number): PanOffset {
  const z = Math.max(1, Number.isFinite(zoom) ? zoom : 1);
  return {
    x: ((z - 1) * Math.max(0, frameWidth)) / 2,
    y: ((z - 1) * Math.max(0, frameHeight)) / 2,
  };
}

/**
 * Limita o pan ao limite do quadro (a imagem nunca sai do quadro).
 *
 * `limit` é o quanto o eixo aceita em cada direção (ver `panLimit`).
 */
export function clampPan(pan: PanOffset, limit: PanOffset): PanOffset {
  const maxX = Math.abs(limit.x);
  const maxY = Math.abs(limit.y);
  const x = Number.isFinite(pan.x) ? pan.x : 0;
  const y = Number.isFinite(pan.y) ? pan.y : 0;
  return {
    x: Math.min(maxX, Math.max(-maxX, x)),
    y: Math.min(maxY, Math.max(-maxY, y)),
  };
}

/**
 * Formata código de sala com traço no meio: ABC-DEF
 */
export function formatCode(code: string): string {
  if (code.length === 6) {
    return `${code.slice(0, 3)}-${code.slice(3)}`;
  }
  return code;
}

/**
 * Limpa código (remove traços, espaços, uppercase)
 */
export function cleanCode(input: string): string {
  return input.replace(/[-\s]/g, '').toUpperCase().slice(0, 6);
}

/**
 * Copia texto para clipboard
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Hosts de loopback: valem para a própria máquina, não para a rede.
 */
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0']);

/** Extrai só o nome do host (sem esquema, porta ou caminho). */
export function hostnameOnly(host: string): string {
  const withoutScheme = host.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  const withoutPath = withoutScheme.split('/')[0];
  const bracketed = withoutPath.match(/^\[([^\]]+)\]/);
  if (bracketed) return bracketed[1].toLowerCase();
  const colon = withoutPath.lastIndexOf(':');
  const name = colon > -1 ? withoutPath.slice(0, colon) : withoutPath;
  return name.trim().toLowerCase();
}

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has(hostnameOnly(host));
}

/**
 * URL do servidor de sinalização (WebSocket)
 *
 * Padrão: mesma máquina que serve a página, na porta 4000 (funciona em
 * localhost e pela LAN). Uma configuração em loopback é ignorada quando a
 * página foi aberta por IP de rede — no celular "localhost" seria o próprio
 * celular, e a conexão com o servidor cairia.
 */
export function getSignalingHost(hostname: string, configuredHost?: string): string {
  const fallback = `${hostname}:4000`;
  if (!configuredHost) return fallback;
  if (isLoopbackHost(configuredHost) && !isLoopbackHost(hostname)) return fallback;
  return configuredHost;
}

/**
 * Servidor de sinalização no Render, no host de produção.
 * O app desktop empacotado não tem hostname útil: a página vem de `tauri.localhost`.
 */
export const DESKTOP_PRODUCTION_SIGNALING_URL = 'wss://telinha-do-botecao.onrender.com';

export interface SignalingLocation {
  hasTauriInternals: boolean;
  protocol: string;
  hostname: string;
  configuredHost?: string;
  signalingUrl?: string;
}

/**
 * Shell do Tauri já com o frontend empacotado.
 * No `tauri dev` a página continua em `http://localhost:3000`, então isto fica falso
 * e o WebSocket segue na máquina local.
 */
export function isDesktopProduction(input: SignalingLocation): boolean {
  if (!input.hasTauriInternals) return false;
  if (input.protocol === 'tauri:') return true;
  return input.hostname === 'tauri.localhost';
}

export function resolveSignalingUrl(input: SignalingLocation): string {
  if (isDesktopProduction(input)) {
    const explicit = input.signalingUrl?.trim();
    if (explicit) return explicit;
    return DESKTOP_PRODUCTION_SIGNALING_URL;
  }
  const protocol = input.protocol === 'https:' ? 'wss:' : 'ws:';
  const host = getSignalingHost(input.hostname, input.configuredHost);
  return `${protocol}//${host}`;
}

/** O shell do Tauri (dev ou .exe). No site isto é falso. */
export function isTauriDesktop(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/** Linux: o shell Tauri roda dentro do Electron. Transmite pela placa, mas não é nó da árvore. */
export function isLinuxShell(tauri: boolean, userAgent: string): boolean {
  return tauri && /Linux/.test(userAgent);
}

/** Desktop que assiste e repassa pelo nó nativo (Windows). O Linux assiste pelo caminho do site. */
export function isNativeStreamShell(tauri: boolean, userAgent: string): boolean {
  return tauri && !isLinuxShell(tauri, userAgent);
}

function currentUserAgent(): string {
  return typeof navigator !== 'undefined' ? navigator.userAgent : '';
}

export function isLinuxDesktop(): boolean {
  return isLinuxShell(isTauriDesktop(), currentUserAgent());
}

export function isNativeStreamDesktop(): boolean {
  return isNativeStreamShell(isTauriDesktop(), currentUserAgent());
}

export function getSignalingUrl(): string {
  const desktop = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
  return resolveSignalingUrl({
    hasTauriInternals: desktop,
    protocol: window.location.protocol,
    hostname: window.location.hostname,
    configuredHost: import.meta.env.VITE_SIGNAL_HOST,
    signalingUrl: import.meta.env.VITE_SIGNALING_URL,
  });
}

/** Origin HTTP(S) do servidor de sinalização (prévia de links, OAuth, etc.). */
export function getSignalingHttpOrigin(): string {
  const wsUrl = new URL(getSignalingUrl());
  wsUrl.protocol = wsUrl.protocol === 'wss:' ? 'https:' : 'http:';
  return wsUrl.origin;
}
