import type { PartySource } from './partyTypes';

const VIDEO_ID = /^[0-9]{6,12}$/;
const HASH = /^[A-Za-z0-9]{8,32}$/;
const VIMEO_HOSTS = new Set([
  'vimeo.com',
  'www.vimeo.com',
  'player.vimeo.com',
]);

/** Nome usado quando o título real ainda não chegou. */
export const VIMEO_UNTITLED = 'Vídeo do Vimeo';

export const VIMEO_LINK_ERROR = 'Cole o link de um vídeo do Vimeo. Canais, vitrines e páginas sob demanda sem o vídeo ainda não são suportados.';

export interface VimeoVideoRef {
  videoId: string;
  /** Hash de vídeo não listado. Vazio em vídeo público. */
  hash: string;
}

/** Identifica domínios oficiais do Vimeo, mesmo quando o link não aponta para um vídeo. */
export function isVimeoUrl(value: string): boolean {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const url = new URL(value.trim());
    return (url.protocol === 'https:' || url.protocol === 'http:')
      && VIMEO_HOSTS.has(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function pathSegments(url: URL): string[] {
  return url.pathname.split('/').filter(Boolean).map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  });
}

function videoIdAt(segments: string[], index: number): string {
  const id = segments[index] ?? '';
  return VIDEO_ID.test(id) ? id : '';
}

function hashAt(segments: string[], index: number): string {
  const value = segments[index] ?? '';
  return HASH.test(value) ? value : '';
}

/**
 * ID numérico (e hash, se houver) de um link de vídeo do Vimeo.
 * Canal, vitrine e sob demanda só entram quando o ID do vídeo está no caminho.
 */
export function parseVimeoVideo(value: string): VimeoVideoRef | null {
  if (typeof value !== 'string' || value.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.toLowerCase();
  if (!VIMEO_HOSTS.has(host)) return null;

  const segments = pathSegments(url);
  const lower = segments.map((part) => part.toLowerCase());
  let videoId = '';
  let hash = '';

  if (host === 'player.vimeo.com') {
    if (lower[0] === 'video') {
      videoId = videoIdAt(segments, 1);
      hash = hashAt(segments, 2);
    }
  } else if (segments.length === 1) {
    videoId = videoIdAt(segments, 0);
  } else if (segments.length === 2 && videoIdAt(segments, 0) && hashAt(segments, 1)) {
    videoId = videoIdAt(segments, 0);
    hash = hashAt(segments, 1);
  } else if (lower[0] === 'video') {
    videoId = videoIdAt(segments, 1);
    hash = hashAt(segments, 2);
  } else if (lower[0] === 'channels') {
    videoId = videoIdAt(segments, 2);
    hash = hashAt(segments, 3);
  } else if (lower[0] === 'groups' && lower[2] === 'videos') {
    videoId = videoIdAt(segments, 3);
    hash = hashAt(segments, 4);
  } else if ((lower[0] === 'showcase' || lower[0] === 'album') && lower[2] === 'video') {
    videoId = videoIdAt(segments, 3);
    hash = hashAt(segments, 4);
  } else if (lower[0] === 'ondemand') {
    videoId = videoIdAt(segments, 2);
    hash = hashAt(segments, 3);
  }

  if (!videoId) return null;
  if (!hash) {
    const queryHash = url.searchParams.get('h') ?? '';
    if (HASH.test(queryHash)) hash = queryHash;
  }
  return { videoId, hash };
}

export function vimeoPartySource(url: string, title?: string): Extract<PartySource, { kind: 'vimeo' }> | null {
  const video = parseVimeoVideo(url);
  if (!video) return null;
  const cleanTitle = typeof title === 'string' ? title.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 120) : '';
  const safe = cleanTitle && !titleNeedsVimeoLookup(cleanTitle) ? cleanTitle : VIMEO_UNTITLED;
  return video.hash
    ? { kind: 'vimeo', title: safe, videoId: video.videoId, hash: video.hash }
    : { kind: 'vimeo', title: safe, videoId: video.videoId };
}

/** O texto ainda é o rótulo genérico: vale buscar o nome público. */
export function titleNeedsVimeoLookup(title: string): boolean {
  const clean = title.replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  return !clean || clean === VIMEO_UNTITLED || /^vimeo$/i.test(clean);
}

export function titleFromVimeoOEmbed(payload: unknown): string {
  const raw = payload && typeof payload === 'object' && 'title' in payload && typeof payload.title === 'string'
    ? payload.title
    : '';
  const clean = raw.replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
  return clean || VIMEO_UNTITLED;
}

export function posterFromVimeoOEmbed(payload: unknown): string {
  const raw = payload && typeof payload === 'object' && 'thumbnail_url' in payload && typeof payload.thumbnail_url === 'string'
    ? payload.thumbnail_url.trim()
    : '';
  if (!raw || raw.length > 2048) return '';
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
    if (url.username || url.password) return '';
    return url.toString();
  } catch {
    return '';
  }
}

const resolvedMeta = new Map<string, { title: string; poster: string }>();
const pendingMeta = new Map<string, Promise<{ title: string; poster: string }>>();

function metaKey(videoId: string, hash?: string): string {
  return hash ? `${videoId}/${hash}` : videoId;
}

/** Título e quadro públicos. Se o Vimeo não responder, a sessão segue com o nome genérico. */
export function loadVimeoMeta(videoId: string, hash?: string): Promise<{ title: string; poster: string }> {
  if (!VIDEO_ID.test(videoId)) return Promise.resolve({ title: VIMEO_UNTITLED, poster: '' });
  const key = metaKey(videoId, hash && HASH.test(hash) ? hash : undefined);
  const cached = resolvedMeta.get(key);
  if (cached) return Promise.resolve(cached);
  const pending = pendingMeta.get(key);
  if (pending) return pending;
  const page = hash && HASH.test(hash) ? `https://vimeo.com/${videoId}/${hash}` : `https://vimeo.com/${videoId}`;
  const job = fetch(`https://vimeo.com/api/oembed.json?url=${encodeURIComponent(page)}&width=1280`, {
    signal: AbortSignal.timeout(4000),
  })
    .then(async (response) => {
      if (!response.ok) return { title: VIMEO_UNTITLED, poster: '' };
      const payload: unknown = await response.json();
      return { title: titleFromVimeoOEmbed(payload), poster: posterFromVimeoOEmbed(payload) };
    })
    .catch(() => ({ title: VIMEO_UNTITLED, poster: '' }))
    .then((meta) => {
      pendingMeta.delete(key);
      resolvedMeta.set(key, meta);
      return meta;
    });
  pendingMeta.set(key, job);
  return job;
}

/**
 * Iframe do player. Título, autor, retrato, selo e controles oficiais ficam desligados;
 * o recorte do CSS esconde o que o Vimeo ainda desenha por cima (logo e compartilhar).
 */
export function vimeoEmbedUrl(videoId: string, hash?: string): string {
  if (!VIDEO_ID.test(videoId)) return '';
  const params = new URLSearchParams({
    title: '0',
    byline: '0',
    portrait: '0',
    badge: '0',
    controls: '0',
    dnt: '1',
    transparent: '0',
    autopause: '0',
    playsinline: '1',
    pip: '0',
    keyboard: '0',
  });
  if (hash && HASH.test(hash)) params.set('h', hash);
  return `https://player.vimeo.com/video/${videoId}?${params.toString()}`;
}

/**
 * O evento `error` do Vimeo também traz a recusa de um comando (trocar a qualidade, a legenda),
 * com o nome do método. O vídeo segue tocando: só os outros erros viram aviso na tela.
 */
export function vimeoErrorIsFatal(data: { name?: string; message?: string; method?: string }): boolean {
  return !data.method || ['PasswordError', 'PrivacyError', 'NotFoundError'].includes(data.name ?? '');
}

export interface VimeoQualityLevel {
  id: string;
  label: string;
  active?: boolean;
}

/** Altura em pixels. 0 quando o id não é um nível (auto, ou um nome que o Vimeo inventar). */
const VIMEO_QUALITY_RANK: Record<string, number> = {
  '240p': 240,
  '360p': 360,
  '540p': 540,
  '720p': 720,
  '1080p': 1080,
  '1440p': 1440,
  '2k': 1440,
  '2160p': 2160,
  '4k': 2160,
};

export function vimeoQualityRank(id: string): number {
  const key = id.trim().toLowerCase();
  const known = VIMEO_QUALITY_RANK[key];
  if (known) return known;
  const pixels = /^(\d+)p$/.exec(key);
  return pixels ? Number(pixels[1]) : 0;
}

/** 720p para cima. Automático não é HD por si: o selo usa o nível que está tocando. */
export function vimeoQualityIsHd(id: string | null | undefined): boolean {
  if (!id) return false;
  return vimeoQualityRank(id) >= 720;
}

export function vimeoQualityLabel(id: string, label?: string): string {
  if (!id || id.toLowerCase() === 'auto') return 'Automático';
  const text = typeof label === 'string' ? label.trim() : '';
  return text || id;
}

/** Maior primeiro. Automático fica de fora: o menu coloca no fim. */
export function vimeoQualityMenu(levels: readonly VimeoQualityLevel[]): VimeoQualityLevel[] {
  const seen = new Set<string>();
  const concrete = levels.filter((level) => {
    const id = level.id.trim().toLowerCase();
    if (!id || id === 'auto' || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  return concrete.sort((left, right) => vimeoQualityRank(right.id) - vimeoQualityRank(left.id) || left.id.localeCompare(right.id));
}

/**
 * O Vimeo devolve a lista completa no carregamento e, depois do play, às vezes
 * só "auto" ou uma lista vazia. A lista já vista permanece.
 */
export function mergeVimeoQualities(previous: readonly VimeoQualityLevel[], next: readonly VimeoQualityLevel[]): VimeoQualityLevel[] {
  const incoming = next.filter((level) => level.id.trim());
  const concrete = incoming.some((level) => level.id.trim().toLowerCase() !== 'auto');
  const hadConcrete = previous.some((level) => level.id.trim().toLowerCase() !== 'auto');
  if (!concrete && hadConcrete) {
    const activeId = incoming.find((level) => level.active && level.id.trim().toLowerCase() !== 'auto')?.id;
    if (!activeId) return [...previous];
    return previous.map((level) => ({ ...level, active: level.id === activeId }));
  }
  return incoming;
}

/** Nível que o vídeo está usando. O flag active do Vimeo vale mais do que o id "auto". */
export function vimeoPlayingQuality(levels: readonly VimeoQualityLevel[], reported: string): string {
  const active = levels.find((level) => level.active && level.id.trim().toLowerCase() !== 'auto');
  if (active) return active.id;
  const raw = reported.trim();
  if (raw && raw.toLowerCase() !== 'auto') return raw;
  return '';
}
