import { vimeoPartySource } from './vimeo.ts';
import { youtubePartySource } from './youtube.ts';

/** Mensagem única quando o texto é um link e o player não consegue abri-lo. */
export const PLAYABLE_LINK_ERROR = 'Esse link não é um vídeo que o player consegue abrir.';

/**
 * Arquivo que o player já abre: MP4, M4V, WebM, MOV e HLS (.m3u8).
 * A mesma lista está em `isDirectPlayableMediaUrl` no servidor.
 */
const DIRECT_MEDIA_EXT = /\.(?:mp4|m4v|webm|mov|m3u8)$/i;
const MAX_URL = 2048;

function parseHttpUrl(value: string): URL | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_URL) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (url.username || url.password) return null;
    return url;
  } catch {
    return null;
  }
}

/** Link direto de arquivo ou playlist HLS. Página sem essa extensão não entra. */
export function isDirectPlayableMediaUrl(value: string): boolean {
  const url = parseHttpUrl(value);
  if (!url) return false;
  return DIRECT_MEDIA_EXT.test(url.pathname.replace(/\/+$/, ''));
}

/**
 * Link que a sala pode tocar: arquivo direto, vídeo do YouTube ou vídeo do Vimeo.
 * Rede social, site genérico, playlist sem o vídeo e esquema que não é http(s) ficam de fora.
 * Vimeo entra porque o player (`PartyVimeoPlayer`) já abre esse tipo de fonte.
 */
export function isPlayablePartyLink(value: string): boolean {
  const url = parseHttpUrl(value);
  if (!url) return false;
  const canonical = url.toString();
  if (isDirectPlayableMediaUrl(canonical)) return true;
  if (youtubePartySource(canonical)) return true;
  if (vimeoPartySource(canonical)) return true;
  return false;
}
