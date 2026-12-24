import type { PartySubtitle } from './partyTypes.ts';

/**
 * Legendas que vêm no mesmo torrent, ao lado do vídeo ("Subs/English.eng.srt"). São da mesma
 * versão do filme: os horários já estão certos, sem sincronia.
 */

/** Como o comando `party_local_torrent_files` devolve: só vídeos e legendas em texto. */
export interface TorrentFiles {
  fileIdx: number;
  files: Array<{ index: number; path: string; size: number }>;
}

/** `party_local_subtitle` lê do torrent quando a URL começa assim. */
const PREFIX = 'telinha-torrent:';
const SUBTITLE = /\.(srt|vtt)$/i;
const PARTIAL = /forced|for[çc]ad|signs?\b|songs?\b|lyrics|karaoke|comment|coment[áa]rio/i;
const SDH = /\bsdh\b|\bcc\b|\bhi\b|hearing/i;

export function isTorrentSubtitle(url: string): boolean {
  return url.startsWith(PREFIX);
}

const baseName = (path: string) => (path.split(/[\\/]/).pop() ?? '').replace(/\.[^.]+$/, '');

/** `pob`, `en`, `und` (o nome não diz) ou `other`. */
function languageOf(name: string): string {
  if (/bra[sz]il|(^|[^a-z])(pt[-_. ]?br|pob)([^a-z]|$)/i.test(name)) return 'pob';
  const words: string[] = name.toLowerCase().match(/\p{L}+/gu) ?? [];
  if (words.length === 0) return 'und';
  return words.includes('english') || words.slice(-2).some((word) => word === 'eng' || word === 'en') ? 'en' : 'other';
}

/**
 * Legendas que são deste vídeo, a melhor primeiro. As de outra língua (`other`) não vão para o
 * menu: servem de régua, com os horários certos para acertar uma baixada.
 */
export function torrentSubtitles({ fileIdx, files }: TorrentFiles): PartySubtitle[] {
  const video = files.find((file) => file.index === fileIdx);
  if (!video) return [];
  const stem = baseName(video.path).toLowerCase();
  const videos = files.filter((file) => !SUBTITLE.test(file.path) && (file === video || !/sample/i.test(file.path)));
  /** Temporada inteira num torrent: só vale a legenda com o nome do episódio, no arquivo ou na pasta. */
  const belongs = (path: string) => {
    if (videos.length === 1) return true;
    return path.toLowerCase().split(/[\\/]/).some((part) => part.startsWith(stem) && !/^[\p{L}\p{N}]/u.test(part.slice(stem.length)));
  };
  return files
    .filter((file) => SUBTITLE.test(file.path) && file.size > 0 && belongs(file.path))
    .flatMap((file) => {
      const name = baseName(file.path);
      const rest = name.toLowerCase().startsWith(stem) ? name.slice(stem.length) : name;
      const lang = PARTIAL.test(rest) ? null : languageOf(rest);
      return lang ? [{ file, lang, sdh: SDH.test(rest) }] : [];
    })
    .sort((a, b) => Number(a.lang === 'other') - Number(b.lang === 'other') || Number(a.sdh) - Number(b.sdh) || b.file.size - a.file.size)
    .map(({ file, lang }) => ({
      lang,
      label: lang === 'pob' ? 'Português (Brasil)' : lang === 'en' ? 'Inglês' : 'Legenda',
      url: `${PREFIX}${file.index}`,
      origin: 'junto do vídeo',
    }));
}
