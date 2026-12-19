import type { PartySource } from './partyTypes';

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'www.youtu.be',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
]);

/** Identifica domínios oficiais do YouTube, mesmo quando o link não aponta para um vídeo. */
export function isYouTubeUrl(value: string): boolean {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const url = new URL(value.trim());
    return (url.protocol === 'https:' || url.protocol === 'http:')
      && YOUTUBE_HOSTS.has(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** Extrai apenas um ID de vídeo de URLs oficiais do YouTube. Playlists isoladas não são aceitas. */
export function parseYouTubeVideoId(value: string): string | null {
  if (typeof value !== 'string' || value.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (!YOUTUBE_HOSTS.has(url.hostname.toLowerCase())) return null;

  const host = url.hostname.toLowerCase();
  let candidate = '';
  if (host === 'youtu.be' || host === 'www.youtu.be') {
    const parts = url.pathname.split('/').filter(Boolean);
    const head = parts[0]?.toLowerCase() ?? '';
    candidate = head === 'live' || head === 'live_stream' ? (parts[1] ?? '') : (parts[0] ?? '');
  } else if (url.pathname === '/watch') {
    candidate = url.searchParams.get('v') ?? '';
  } else {
    const segments = url.pathname.split('/').filter(Boolean);
    if (segments.length >= 2 && ['embed', 'shorts', 'live', 'v'].includes(segments[0].toLowerCase())) {
      candidate = segments[1] ?? '';
    }
  }
  return VIDEO_ID.test(candidate) ? candidate : null;
}

/**
 * Link no formato de live do YouTube. Não vale para VOD: `/watch?v=` e `youtu.be/ID`
 * comuns continuam vídeo normal. Entra `/live/ID`, canal `/live`, `youtu.be/live/ID`
 * e o mesmo vídeo quando o próprio link marca `live` (query ou `feature`).
 */
export function isYouTubeLiveStyleUrl(value: string): boolean {
  if (typeof value !== 'string' || value.length > 2048) return false;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  if (!YOUTUBE_HOSTS.has(url.hostname.toLowerCase())) return false;
  const segments = url.pathname.split('/').filter(Boolean).map((part) => {
    try {
      return decodeURIComponent(part).toLowerCase();
    } catch {
      return part.toLowerCase();
    }
  });
  if (segments.some((part) => part === 'live' || part === 'live_stream')) return true;
  const liveFlag = (url.searchParams.get('live') ?? '').trim().toLowerCase();
  if (liveFlag && liveFlag !== '0' && liveFlag !== 'false' && liveFlag !== 'no') return true;
  const feature = (url.searchParams.get('feature') ?? '').trim().toLowerCase();
  return feature === 'live' || feature === 'live_stream';
}

/**
 * Quadros que o YouTube publica em i.ytimg.com, do maior para o menor.
 * Banner e card pedem a mesma lista: o mosaico estica a thumb, e a de 320 px fica pixelada.
 * hqdefault (480×360) só entra se os 16:9 faltarem.
 */
const YOUTUBE_THUMB_HOST = /^https:\/\/(?:i\.ytimg\.com|img\.youtube\.com)\/vi\/([A-Za-z0-9_-]{11})\/[^/?#]+$/;

const YOUTUBE_THUMB_FILES = ['maxresdefault.jpg', 'hq720.jpg', 'sddefault.jpg', 'hqdefault.jpg'] as const;

export function youtubePosterUrl(videoId: string): string | null {
  if (!VIDEO_ID.test(videoId)) return null;
  return `https://i.ytimg.com/vi/${videoId}/hq720.jpg`;
}

/** ID quando a imagem salva já é um quadro do YouTube. Uma thumb enviada pela pessoa não entra aqui. */
export function youtubeVideoIdFromPoster(poster: string): string | null {
  const id = poster.trim().match(YOUTUBE_THUMB_HOST)?.[1] ?? '';
  return VIDEO_ID.test(id) ? id : null;
}

/** Do maior quadro do lugar até o que o YouTube sempre tem. */
export function youtubeThumbSources(poster: string | undefined, videoId: string | undefined, slot: 'hero' | 'card'): string[] {
  const custom = poster?.trim() ?? '';
  const fromPoster = custom ? youtubeVideoIdFromPoster(custom) : null;
  if (custom && !fromPoster) return [custom];
  const id = videoId && VIDEO_ID.test(videoId) ? videoId : fromPoster;
  if (!id) return [];
  return YOUTUBE_THUMB_FILES.map((file) => `https://i.ytimg.com/vi/${id}/${file}`);
}

/** Título usado quando o nome real ainda não chegou. Nunca inclui o ID. */
export const YOUTUBE_UNTITLED = 'Vídeo do YouTube';

const FALLBACK_WITH_ID = /^YouTube\s*[·•|:–—-]\s*([A-Za-z0-9_-]{11})$/i;

export function youtubeIdFromTitle(title: string): string | null {
  const match = title.replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().match(FALLBACK_WITH_ID);
  const id = match?.[1] ?? '';
  return VIDEO_ID.test(id) ? id : null;
}

/** O título de fallback guarda o ID. Um nome escolhido pela pessoa, não. */
export function titleExposesYouTubeId(title: string, videoId?: string): boolean {
  const clean = title.replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean || /^youtube$/i.test(clean)) return true;
  if (videoId && clean === videoId) return true;
  return youtubeIdFromTitle(clean) !== null;
}

/** Ainda não temos o nome real: ou o texto é o ID, ou é o rótulo genérico. */
export function titleNeedsYouTubeLookup(title: string, videoId?: string): boolean {
  if (!videoId || !VIDEO_ID.test(videoId)) return false;
  const clean = title.replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  return titleExposesYouTubeId(clean, videoId) || clean === YOUTUBE_UNTITLED;
}

export function youtubePartySource(url: string, title?: string): Extract<PartySource, { kind: 'youtube' }> | null {
  const videoId = parseYouTubeVideoId(url);
  if (!videoId) return null;
  const cleanTitle = typeof title === 'string' ? title.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 120) : '';
  const safe = cleanTitle && !titleExposesYouTubeId(cleanTitle, videoId) ? cleanTitle : YOUTUBE_UNTITLED;
  let canonical = '';
  try {
    canonical = new URL(url.trim()).toString();
  } catch {
    canonical = '';
  }
  if (canonical && isYouTubeLiveStyleUrl(canonical)) {
    return { kind: 'youtube', title: safe, videoId, live: true, url: canonical };
  }
  return { kind: 'youtube', title: safe, videoId };
}

export function titleFromYouTubeOEmbed(payload: unknown, videoId: string): string {
  const raw = payload && typeof payload === 'object' && 'title' in payload && typeof payload.title === 'string'
    ? payload.title
    : '';
  const clean = raw.replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
  return clean && !titleExposesYouTubeId(clean, videoId) ? clean : YOUTUBE_UNTITLED;
}

const resolvedTitles = new Map<string, string>();
const pendingTitles = new Map<string, Promise<string>>();
const titleListeners = new Set<() => void>();

export function cachedYouTubeTitle(videoId: string): string | null {
  return resolvedTitles.get(videoId) ?? null;
}

export function subscribeYouTubeTitles(listener: () => void): () => void {
  titleListeners.add(listener);
  return () => titleListeners.delete(listener);
}

function publishYouTubeTitle(videoId: string, title: string) {
  resolvedTitles.set(videoId, title);
  for (const listener of titleListeners) listener();
}

/** Nome público do vídeo. Se o texto ainda for o ID, usa o título já resolvido ou um nome genérico. */
export function youtubeDisplayTitle(title: string, videoId?: string): string {
  const clean = title.replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  const cached = videoId ? resolvedTitles.get(videoId) : undefined;
  if (cached && titleNeedsYouTubeLookup(clean, videoId)) return cached;
  const embedded = youtubeIdFromTitle(clean);
  if (embedded) return resolvedTitles.get(embedded) || YOUTUBE_UNTITLED;
  if (videoId && titleExposesYouTubeId(clean, videoId)) return cached || YOUTUBE_UNTITLED;
  return clean;
}

/** Busca o título oficial. O ID não entra no texto guardado. */
export function loadYouTubeTitle(videoId: string): Promise<string> {
  if (!VIDEO_ID.test(videoId)) return Promise.resolve(YOUTUBE_UNTITLED);
  const cached = resolvedTitles.get(videoId);
  if (cached) return Promise.resolve(cached);
  const pending = pendingTitles.get(videoId);
  if (pending) return pending;
  const job = fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}&format=json`, {
    signal: AbortSignal.timeout(4000),
  })
    .then(async (response) => {
      if (!response.ok) return YOUTUBE_UNTITLED;
      return titleFromYouTubeOEmbed(await response.json(), videoId);
    })
    .catch(() => YOUTUBE_UNTITLED)
    .then((title) => {
      pendingTitles.delete(videoId);
      publishYouTubeTitle(videoId, title);
      return title;
    });
  pendingTitles.set(videoId, job);
  return job;
}

export function ensureYouTubeTitle(videoId: string): void {
  void loadYouTubeTitle(videoId);
}

/** O domínio nocookie recusa o WebView2 com o erro 150 no mesmo vídeo que o Chrome reproduz. */
export function youtubeEmbedHost(desktop: boolean): string {
  return desktop ? 'https://www.youtube.com' : 'https://www.youtube-nocookie.com';
}

/**
 * Ponto ao vivo de verdade. Em live, `getDuration()` do YouTube vem cerca de 1 h à frente do que
 * já foi ao ar (medido em dez/2026: duração 16408 s com o ponto ao vivo em 12836 s), então não
 * serve de borda. O player manda o fim do trecho que dá para assistir em `progressState.seekableEnd`;
 * sem ele, fica a duração.
 */
export function youtubeLiveHead(progressState: unknown, duration: number): number {
  const end = (progressState as { seekableEnd?: unknown } | null | undefined)?.seekableEnd;
  if (typeof end === 'number' && Number.isFinite(end) && end > 0) return end;
  return duration;
}

/** Atraso máximo até a borda em que a transmissão ainda conta como sincronizada. */
export const YOUTUBE_LIVE_SYNC_GAP_S = 15;

/** Transmissão acontecendo agora. Um vídeo que já foi live não entra aqui. */
export function youtubeBroadcastIsLive(data: { isLive?: boolean | number } | null | undefined): boolean {
  return data?.isLive === true || data?.isLive === 1;
}

/** Perto o bastante da borda para a barra ficar cheia e a etiqueta ficar vermelha. */
export function youtubeAtLiveEdge(current: number, duration: number, gap = YOUTUBE_LIVE_SYNC_GAP_S): boolean {
  return duration > 0 && current >= 0 && duration - current <= gap;
}

/** Folga antes do fim da live: o fim exato ainda não tem trecho baixado e só carrega. */
export const YOUTUBE_LIVE_EDGE_MARGIN_S = 4;
/** Intervalo mínimo entre correções automáticas de posição numa live. */
export const YOUTUBE_LIVE_RESEEK_COOLDOWN_MS = 8_000;

/** Para onde pular quando a sala segue a borda: um pouco antes do fim, onde o vídeo já existe. */
export function youtubeLiveEdgeTarget(duration: number): number {
  return Math.max(0, duration - YOUTUBE_LIVE_EDGE_MARGIN_S);
}

/**
 * Pode corrigir a posição da live agora? Não enquanto carrega (cada pulo recomeça o carregamento)
 * nem logo depois de outro pulo. Sem isso, uma travada vira um laço: pula para a borda, carrega,
 * a borda anda, pula de novo a cada meio segundo.
 */
export function youtubeLiveMayReseek(input: { buffering: boolean; sinceLastSeekMs: number }): boolean {
  return !input.buffering && input.sinceLastSeekMs >= YOUTUBE_LIVE_RESEEK_COOLDOWN_MS;
}

/** A sala pediu a borda da live, não um ponto antigo do replay. */
export function youtubeRoomFollowsLiveEdge(expected: number, duration: number, gap = YOUTUBE_LIVE_SYNC_GAP_S): boolean {
  return youtubeAtLiveEdge(expected, duration, gap);
}

/**
 * A sessão ainda está no relógio de um vídeo comum, presa na origem.
 * Nesse caso a live abre na borda, já tocando.
 */
export function youtubeLiveShouldTakeEdge(input: {
  live: boolean;
  booted: boolean;
  duration: number;
  position: number;
  expected: number;
}): boolean {
  if (!input.live || input.booted || input.duration <= 0) return false;
  if (youtubeRoomFollowsLiveEdge(input.expected, input.duration)) return false;
  return input.position < 1;
}

/** URL do iframe. O referenciador vai na query porque o WebView2 omite o cabeçalho Referer. */
/** Altura das faixas que o YouTube desenha por cima do vídeo (título/canal no topo, marca embaixo). */
export const YOUTUBE_OVERLAY_PAD_PX = 80;

/**
 * Caixa do iframe do YouTube dentro de uma área W×H: largura exata do vídeo 16:9 e altura
 * com uma folga em cima e embaixo que fica fora da área (cortada pelo overflow). O vídeo
 * continua do mesmo tamanho, mas o título, o canal e a marca do YouTube, presos às bordas
 * do iframe, caem fora da tela.
 */
export function youtubeFrameBox(width: number, height: number, pad = YOUTUBE_OVERLAY_PAD_PX): { left: number; top: number; width: number; height: number } {
  if (!(width > 0) || !(height > 0)) return { left: 0, top: 0, width: Math.max(0, width), height: Math.max(0, height) };
  const videoWidth = Math.min(width, (height * 16) / 9);
  return {
    left: Math.round((width - videoWidth) / 2),
    top: -pad,
    width: Math.round(videoWidth),
    height: Math.round(height + pad * 2),
  };
}

export function youtubeEmbedUrl(videoId: string, options: { origin: string; pageUrl: string; desktop: boolean }): string {
  const params = new URLSearchParams({
    autoplay: '0',
    controls: '0',
    disablekb: '1',
    enablejsapi: '1',
    fs: '0',
    cc_load_policy: '0',
    iv_load_policy: '3',
    modestbranding: '1',
    playsinline: '1',
    rel: '0',
    origin: options.origin,
  });
  if (options.desktop) params.set('widget_referrer', options.pageUrl);
  return `${youtubeEmbedHost(options.desktop)}/embed/${encodeURIComponent(videoId)}?${params.toString()}`;
}

/**
 * Volume que vai para o player do YouTube: o do slider vezes o "Volume de saída" do app
 * (o iframe não passa pelo WebAudio, então o volume geral é aplicado aqui), até 100%.
 * Zero vira mute de verdade: só `setVolume(0)` seguido de `unMute()` deixava o YouTube
 * voltar ao volume anterior.
 */
export function youtubeAudioLevel(volume: number, outputGain: number, muted: boolean): { percent: number; mute: boolean } {
  const level = Number.isFinite(volume) && Number.isFinite(outputGain) ? volume * outputGain : 0;
  const percent = Math.round(Math.min(1, Math.max(0, level)) * 100);
  return { percent, mute: muted || percent === 0 };
}
