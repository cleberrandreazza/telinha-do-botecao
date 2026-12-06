const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const SPEC_MARK = '"playerStoryboardSpecRenderer"';
const FETCH_TIMEOUT_MS = 4000;
const BODY_LIMIT = 3_000_000;
const HIT_TTL_MS = 10 * 60 * 1000;
const MISS_TTL_MS = 60 * 1000;
const CACHE_MAX = 128;
const YOUTUBE_HOSTS = new Set(['www.youtube.com', 'youtube.com', 'm.youtube.com', 'consent.youtube.com']);
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** @type {Map<string, { at: number, spec: string | null }>} */
const cache = new Map();

export function youtubeWatchUrl(videoId) {
  if (typeof videoId !== 'string' || !VIDEO_ID.test(videoId)) return null;
  return `https://www.youtube.com/watch?v=${videoId}`;
}

function decodeSpec(raw) {
  if (!raw || raw.length > 8000) return null;
  try {
    const spec = JSON.parse(`"${raw}"`);
    return typeof spec === 'string' ? spec : null;
  } catch {
    return null;
  }
}

/** O renderer de live tem outro nome. Aqui só entra a fita estática. */
export function extractStoryboardSpec(html) {
  if (typeof html !== 'string' || html.length === 0) return null;
  let from = 0;
  while (from < html.length) {
    const at = html.indexOf(SPEC_MARK, from);
    if (at < 0) return null;
    const slice = html.slice(at, at + SPEC_MARK.length + 8000);
    const match = /"spec"\s*:\s*"((?:\\.|[^"\\])*)"/.exec(slice);
    if (match?.[1]) {
      const spec = decodeSpec(match[1]);
      if (spec?.includes('|') && spec.startsWith('https://i.ytimg.com/sb/')) return spec;
    }
    from = at + SPEC_MARK.length;
  }
  return null;
}

function cacheGet(videoId) {
  const entry = cache.get(videoId);
  if (!entry) return undefined;
  const ttl = entry.spec ? HIT_TTL_MS : MISS_TTL_MS;
  if (Date.now() - entry.at > ttl) {
    cache.delete(videoId);
    return undefined;
  }
  return entry.spec;
}

function cacheSet(videoId, spec) {
  cache.set(videoId, { at: Date.now(), spec });
  if (cache.size <= CACHE_MAX) return;
  const oldest = cache.keys().next().value;
  if (oldest) cache.delete(oldest);
}

async function readLimited(response) {
  const reader = response.body?.getReader();
  if (!reader) return '';
  let total = 0;
  const chunks = [];
  while (total < BODY_LIMIT) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    const slice = value.byteLength + total > BODY_LIMIT ? value.subarray(0, BODY_LIMIT - total) : value;
    chunks.push(slice);
    total += slice.byteLength;
    if (total >= BODY_LIMIT) break;
  }
  void reader.cancel().catch(() => {});
  return Buffer.concat(chunks).toString('utf8');
}

export async function fetchYouTubeStoryboardSpec(videoId) {
  const url = youtubeWatchUrl(videoId);
  if (!url) return null;
  const cached = cacheGet(videoId);
  if (cached !== undefined) return cached;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'en',
        'User-Agent': USER_AGENT,
        Cookie: 'SOCS=CAI',
      },
    });
    const finalHost = new URL(response.url).hostname.toLowerCase();
    if (!response.ok || !YOUTUBE_HOSTS.has(finalHost)) {
      cacheSet(videoId, null);
      return null;
    }
    const spec = extractStoryboardSpec(await readLimited(response));
    cacheSet(videoId, spec);
    return spec;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function writeJson(res, status, body, cache) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': cache,
  });
  res.end(JSON.stringify(body));
}

export async function handleYouTubeStoryboardRequest(req, res) {
  if (req.method !== 'GET') {
    writeJson(res, 405, { spec: null }, 'no-store');
    return;
  }
  const requestUrl = new URL(req.url || '/', 'http://localhost');
  const videoId = requestUrl.searchParams.get('v') ?? '';
  if (!youtubeWatchUrl(videoId)) {
    writeJson(res, 400, { spec: null }, 'no-store');
    return;
  }
  const spec = await fetchYouTubeStoryboardSpec(videoId);
  writeJson(res, 200, { spec }, spec ? 'public, max-age=600' : 'no-store');
}
