import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

const FETCH_TIMEOUT_MS = 2500;
const HEAD_READ_BYTES = 96 * 1024;
const CACHE_MAX = 256;
const CACHE_TTL_MS = 10 * 60 * 1000;

/** @type {Map<string, { at: number, data: object }>} */
const cache = new Map();

function isPrivateIpv4(host) {
  const parts = host.split('.').map((p) => parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return true;
  const [a, b] = parts;
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateIpv6(host) {
  const normalized = host.toLowerCase();
  if (normalized === '::' || normalized === '::1') return true;
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
  if (normalized.startsWith('fe80:')) return true;
  if (normalized.startsWith('::ffff:')) {
    const v4 = normalized.slice('::ffff:'.length);
    if (isIP(v4) === 4) return isPrivateIpv4(v4);
  }
  return false;
}

function hostnameBlocked(hostname) {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host.endsWith('.local')) return true;
  if (host === 'metadata.google.internal' || host === 'metadata' || host.endsWith('.internal')) return true;
  const ipKind = isIP(host);
  if (ipKind === 4) return isPrivateIpv4(host);
  if (ipKind === 6) return isPrivateIpv6(host);
  return false;
}

async function resolveHostBlocked(hostname) {
  if (hostnameBlocked(hostname)) return true;
  try {
    const records = await lookup(hostname, { all: true, verbatim: true });
    for (const record of records) {
      if (hostnameBlocked(record.address)) return true;
    }
  } catch {
    return true;
  }
  return false;
}

export function previewUrlAllowed(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  return url;
}

export async function assertPreviewUrlSafe(url) {
  if (hostnameBlocked(url.hostname)) {
    throw new Error('URL bloqueada');
  }
  if (isIP(url.hostname)) return;
  const blocked = await resolveHostBlocked(url.hostname);
  if (blocked) throw new Error('URL bloqueada');
}

function readMeta(html, attr, key) {
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const patterns = [
    new RegExp(`<meta[^>]+(?:property|name)=["']${escapedKey}["'][^>]+content=["']([^"']+)["']`, 'i'),
    new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${escapedKey}["']`, 'i'),
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(html);
    if (match?.[1]) return match[1].trim();
  }
  return '';
}

function readTitle(html) {
  const match = /<title[^>]*>([^<]{1,300})<\/title>/i.exec(html);
  return match?.[1]?.trim() ?? '';
}

function absolutizeImage(url, base) {
  try {
    return new URL(url, base).toString();
  } catch {
    return '';
  }
}

export function parseOpenGraph(html, pageUrl) {
  const title = readMeta(html, 'property', 'og:title') || readTitle(html);
  const description = readMeta(html, 'property', 'og:description') || readMeta(html, 'name', 'description');
  const siteName = readMeta(html, 'property', 'og:site_name');
  const imageRaw = readMeta(html, 'property', 'og:image');
  const image = imageRaw ? absolutizeImage(imageRaw, pageUrl) : '';
  if (!title && !description && !image && !siteName) return null;
  return {
    url: pageUrl,
    title: title.slice(0, 200),
    description: description.slice(0, 400),
    image: image.slice(0, 600),
    siteName: siteName.slice(0, 120),
  };
}

function cacheGet(key) {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.at > CACHE_TTL_MS) {
    cache.delete(key);
    return null;
  }
  return entry.data;
}

function cacheSet(key, data) {
  cache.set(key, { at: Date.now(), data });
  if (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
}

async function fetchHead(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
        'User-Agent': 'TelinhaLinkPreview/1.0',
      },
    });
    await assertPreviewUrlSafe(new URL(response.url));
    if (!response.ok && response.status !== 403) {
      throw new Error(`HTTP ${response.status}`);
    }
    const reader = response.body?.getReader();
    if (!reader) return '';
    let total = 0;
    const chunks = [];
    while (total < HEAD_READ_BYTES) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const slice = value.byteLength + total > HEAD_READ_BYTES
        ? value.subarray(0, HEAD_READ_BYTES - total)
        : value;
      chunks.push(slice);
      total += slice.byteLength;
      if (total >= HEAD_READ_BYTES) break;
    }
    void reader.cancel().catch(() => {});
    const buffer = Buffer.concat(chunks);
    return buffer.toString('utf8');
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchLinkPreview(rawUrl) {
  const parsed = previewUrlAllowed(rawUrl);
  if (!parsed) throw new Error('URL inválida');
  const cacheKey = parsed.toString();
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  await assertPreviewUrlSafe(parsed);
  const html = await fetchHead(parsed);
  const headClose = html.search(/<\/head>/i);
  const slice = headClose >= 0 ? html.slice(0, headClose) : html;
  const data = parseOpenGraph(slice, parsed.toString()) ?? {
    url: parsed.toString(),
    title: '',
    description: '',
    image: '',
    siteName: parsed.hostname,
  };
  cacheSet(cacheKey, data);
  return data;
}

export async function handleLinkPreviewRequest(req, res) {
  if (req.method !== 'GET') {
    res.writeHead(405);
    res.end();
    return;
  }
  const requestUrl = new URL(req.url || '/', 'http://localhost');
  const target = requestUrl.searchParams.get('url');
  if (!target) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'url obrigatória' }));
    return;
  }
  try {
    const data = await fetchLinkPreview(target);
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'public, max-age=300',
    });
    res.end(JSON.stringify(data));
  } catch (error) {
    const message = error instanceof Error ? error.message : 'falha na prévia';
    res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: message }));
  }
}