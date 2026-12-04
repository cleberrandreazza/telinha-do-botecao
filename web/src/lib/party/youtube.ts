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
    candidate = url.pathname.split('/').filter(Boolean)[0] ?? '';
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

export function youtubePartySource(url: string, title?: string): Extract<PartySource, { kind: 'youtube' }> | null {
  const videoId = parseYouTubeVideoId(url);
  if (!videoId) return null;
  const fallback = `YouTube · ${videoId}`;
  const cleanTitle = typeof title === 'string' ? title.replace(/[\x00-\x1f]/g, ' ').trim().slice(0, 120) : '';
  return { kind: 'youtube', title: cleanTitle || fallback, videoId };
}
