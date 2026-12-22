/**
 * Miniaturas da linha do tempo do Vimeo (`request.thumb_preview` do config do player).
 * O config vem de dentro da página de embed, a mesma que o player abre: o endereço `/config`
 * sozinho responde 403 para a maioria dos vídeos. Sem CORS, o navegador pede aqui.
 * Só devolve a sprite (URL assinada da CDN do Vimeo) e as medidas da grade.
 */
const VIDEO_ID = /^[0-9]{6,12}$/;
const HASH = /^[A-Za-z0-9]{8,32}$/;
const FETCH_TIMEOUT_MS = 4000;
const HIT_TTL_MS = 10 * 60 * 1000;
const MISS_TTL_MS = 60 * 1000;
const CACHE_MAX = 128;
const BODY_LIMIT = 3_000_000;
const CONFIG_MARK = 'playerConfig = ';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** @type {Map<string, { at: number, preview: object | null }>} */
const cache = new Map();

export function vimeoEmbedUrl(videoId, hash = '') {
  if (typeof videoId !== 'string' || !VIDEO_ID.test(videoId)) return null;
  if (hash && (typeof hash !== 'string' || !HASH.test(hash))) return null;
  return `https://player.vimeo.com/video/${videoId}?dnt=1${hash ? `&h=${hash}` : ''}`;
}

/** Config do player embutido no HTML do embed. */
export function extractVimeoConfig(html) {
  if (typeof html !== 'string') return null;
  const mark = html.indexOf(CONFIG_MARK);
  if (mark < 0) return null;
  const start = mark + CONFIG_MARK.length;
  const end = html.indexOf('</script>', start);
  if (end < 0) return null;
  try {
    return JSON.parse(html.slice(start, end).trim().replace(/;$/, ''));
  } catch {
    return null;
  }
}

/** Site que embute o vídeo: alguns só abrem nos domínios que o dono liberou. */
export function embedReferer(origin) {
  return typeof origin === 'string' && /^https?:\/\/[a-z0-9.:-]{1,253}$/i.test(origin) ? `${origin}/` : '';
}

async function readLimited(response) {
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body ?? []) {
    total += chunk.byteLength;
    if (total > BODY_LIMIT) return '';
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function boundedInt(value, min, max) {
  return Number.isInteger(value) && value >= min && value <= max ? value : null;
}

/** Valida o `thumb_preview` do config. Qualquer coisa fora do esperado vira null. */
export function parseVimeoThumbPreview(config) {
  const raw = config?.request?.thumb_preview;
  if (!raw || typeof raw !== 'object' || typeof raw.url !== 'string' || raw.url.length > 2048) return null;
  let url;
  try {
    url = new URL(raw.url);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.vimeocdn.com')) return null;
  if (/[\s"'()\\]/.test(raw.url)) return null;
  const width = boundedInt(raw.width, 1, 20_000);
  const height = boundedInt(raw.height, 1, 20_000);
  const frameWidth = boundedInt(raw.frame_width, 1, 2_000);
  const frameHeight = boundedInt(raw.frame_height, 1, 2_000);
  const columns = boundedInt(raw.columns, 1, 100);
  const frames = boundedInt(raw.frames, 1, 10_000);
  if (!width || !height || !frameWidth || !frameHeight || !columns || !frames) return null;
  return { url: url.toString(), width, height, frameWidth, frameHeight, columns, frames };
}

function cacheGet(key) {
  const entry = cache.get(key);
  if (!entry) return undefined;
  if (Date.now() - entry.at > (entry.preview ? HIT_TTL_MS : MISS_TTL_MS)) {
    cache.delete(key);
    return undefined;
  }
  return entry.preview;
}

function cacheSet(key, preview) {
  cache.set(key, { at: Date.now(), preview });
  if (cache.size <= CACHE_MAX) return;
  const oldest = cache.keys().next().value;
  if (oldest) cache.delete(oldest);
}

export async function fetchVimeoThumbPreview(videoId, hash = '', referer = '') {
  const url = vimeoEmbedUrl(videoId, hash);
  if (!url) return null;
  const key = `${url} ${referer}`;
  const cached = cacheGet(key);
  if (cached !== undefined) return cached;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      redirect: 'error',
      signal: controller.signal,
      headers: { Accept: 'text/html', 'User-Agent': USER_AGENT, ...(referer ? { Referer: referer } : {}) },
    });
    if (!response.ok) {
      cacheSet(key, null);
      return null;
    }
    const preview = parseVimeoThumbPreview(extractVimeoConfig(await readLimited(response)));
    cacheSet(key, preview);
    return preview;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function writeJson(res, status, body, cacheControl) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': cacheControl,
  });
  res.end(JSON.stringify(body));
}

export async function handleVimeoStoryboardRequest(req, res) {
  if (req.method !== 'GET') {
    writeJson(res, 405, { preview: null }, 'no-store');
    return;
  }
  const requestUrl = new URL(req.url || '/', 'http://localhost');
  const videoId = requestUrl.searchParams.get('id') ?? '';
  const hash = requestUrl.searchParams.get('h') ?? '';
  if (!vimeoEmbedUrl(videoId, hash)) {
    writeJson(res, 400, { preview: null }, 'no-store');
    return;
  }
  const preview = await fetchVimeoThumbPreview(videoId, hash, embedReferer(req.headers.origin));
  writeJson(res, 200, { preview }, preview ? 'public, max-age=600' : 'no-store');
}
