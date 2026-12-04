/**
 * Transport Stremio: a configuração do usuário vai num segmento
 * imediatamente antes de `/manifest.json`, e as rotas saem dessa base.
 * O segmento pode ser base64url (protocolo) ou o JSON percent-encoded
 * que a página de configuração do addon copia.
 *
 *   {raiz}/{config}/manifest.json
 *   {base}/catalog/{type}/{id}.json
 *   {base}/catalog/{type}/{id}/{extra}.json
 *   {base}/meta/{type}/{id}.json
 *   {base}/stream/{type}/{id}.json
 *   {base}/subtitles/{type}/{id}.json
 */

const CONFIG_KEY = /^[a-zA-Z][a-zA-Z0-9_-]{0,40}$/;

export function encodeAddonConfig(config: Record<string, string>): string {
  const bytes = new TextEncoder().encode(JSON.stringify(config));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function configRecord(value: unknown): Record<string, string> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (!CONFIG_KEY.test(key)) return null;
    if (typeof item === 'string') out[key] = item.slice(0, 200);
    else if (typeof item === 'number' || typeof item === 'boolean') out[key] = String(item);
    else return null;
  }
  return out;
}

/** JSON cru ou percent-encoded, como no link copiado da configuração do addon. */
function decodeJsonConfigSegment(segment: string): Record<string, string> | null {
  let text = segment.trim();
  if (!text) return null;
  if (text.includes('%')) {
    try {
      text = decodeURIComponent(text);
    } catch {
      return null;
    }
  }
  if (!text.startsWith('{') || !text.endsWith('}')) return null;
  try {
    return configRecord(JSON.parse(text));
  } catch {
    return null;
  }
}

/** `null` quando o segmento não é um JSON de configuração. */
export function decodeAddonConfig(segment: string): Record<string, string> | null {
  const fromJson = decodeJsonConfigSegment(segment);
  if (fromJson) return fromJson;
  if (!/^[A-Za-z0-9_-]{4,2048}$/.test(segment)) return null;
  try {
    let padded = segment.replace(/-/g, '+').replace(/_/g, '/');
    while (padded.length % 4) padded += '=';
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return configRecord(JSON.parse(new TextDecoder().decode(bytes)));
  } catch {
    return null;
  }
}

/** Tira um segmento de config que já esteja no fim da raiz, para não duplicar a rota. */
function withoutConfigSegment(root: string): string {
  try {
    const parsed = new URL(root);
    const parts = parsed.pathname.replace(/\/+$/, '').split('/').filter(Boolean);
    const last = parts[parts.length - 1];
    const decoded = last ? decodeAddonConfig(last) : null;
    if (decoded && Object.keys(decoded).length > 0) parts.pop();
    return `${parsed.origin}${parts.length ? `/${parts.join('/')}` : ''}`;
  } catch {
    return root.replace(/\/$/, '');
  }
}

export interface AddonLocation {
  /** Origem + prefixo, sem config e sem `/manifest.json`. */
  root: string;
  /** `{root}/manifest.json`. */
  manifestUrl: string;
  /** Config já presente na URL colada, se houver. */
  config: Record<string, string> | null;
}

/** Separa raiz, manifest e config de uma URL que termina em `manifest.json`. */
export function splitAddonManifestUrl(url: string): AddonLocation {
  const parsed = new URL(url);
  let path = parsed.pathname.replace(/\/+$/, '');
  if (!path.toLowerCase().endsWith('/manifest.json')) {
    throw new Error('A URL do addon precisa terminar em manifest.json.');
  }
  path = path.slice(0, -'/manifest.json'.length);
  const parts = path.split('/').filter(Boolean);
  let config: Record<string, string> | null = null;
  if (parts.length > 0) {
    const decoded = decodeAddonConfig(parts[parts.length - 1]!);
    if (decoded && Object.keys(decoded).length > 0) {
      config = decoded;
      parts.pop();
    }
  }
  const root = `${parsed.origin}${parts.length ? `/${parts.join('/')}` : ''}`;
  return { root, manifestUrl: `${root}/manifest.json`, config };
}

/** Base das rotas. Com addon configurável, inclui um único segmento da config. */
export function addonTransportBase(root: string, config: Record<string, string>, configurable: boolean): string {
  const normalized = (configurable ? withoutConfigSegment(root) : root).replace(/\/$/, '');
  if (!configurable || Object.keys(config).length === 0) return normalized;
  return `${normalized}/${encodeAddonConfig(config)}`;
}

export function catalogExtraPath(extra: Record<string, string | number | undefined>): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined || value === '') continue;
    if (!CONFIG_KEY.test(key)) continue;
    parts.push(`${key}=${encodeURIComponent(String(value))}`);
  }
  return parts.join('&');
}

function joinResource(base: string, resource: 'catalog' | 'meta' | 'stream' | 'subtitles', type: string, id: string, extraPath = ''): string {
  const root = base.replace(/\/$/, '');
  const path = `${root}/${resource}/${encodeURIComponent(type)}/${encodeURIComponent(id)}`;
  return extraPath ? `${path}/${extraPath}.json` : `${path}.json`;
}

export function catalogRequestUrl(
  base: string,
  type: string,
  id: string,
  extra?: Record<string, string | number | undefined>,
): string {
  return joinResource(base, 'catalog', type, id, extra ? catalogExtraPath(extra) : '');
}

export function metaRequestUrl(base: string, type: string, id: string): string {
  return joinResource(base, 'meta', type, id);
}

export function streamRequestUrl(base: string, type: string, id: string): string {
  return joinResource(base, 'stream', type, id);
}

export function subtitlesRequestUrl(base: string, type: string, id: string, extra?: Record<string, string | number | undefined>): string {
  return joinResource(base, 'subtitles', type, id, extra ? catalogExtraPath(extra) : '');
}
