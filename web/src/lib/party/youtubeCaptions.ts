import type { PartySubtitle } from './partyTypes.ts';
import { parseTimedText, type TimedText } from './subtitleTranslation.ts';

/** Legendas do próprio YouTube quando o vídeo toca no mpv. O endereço fica no Rust. */
export interface YouTubeCaption {
  key: string;
  label: string;
  /** Reconhecimento de fala do YouTube. */
  auto: boolean;
}

/** Mesma chave do player oficial: a escolha vale nos dois. Vazio = sem legenda. */
export const CAPTION_LANG_KEY = 'botecao-party-caption-lang';

const PREFIX = 'youtube-caption:';
const isPortuguese = (code: string) => /^pt(-|$)/i.test(code);

/** O código `pt` do YouTube é o português do Brasil. */
function languageOf(key: string): string {
  if (isPortuguese(key)) return 'pob';
  return /^en(-|$)/i.test(key) ? 'en' : key.split('-')[0]!.toLowerCase();
}

export function youtubeSubtitles(videoId: string, captions: readonly YouTubeCaption[]): PartySubtitle[] {
  return captions.map((item) => ({
    lang: languageOf(item.key),
    label: item.label,
    url: `${PREFIX}${videoId}:${item.key}`,
    siteLabel: item.auto ? 'Legenda automática' : item.label,
  }));
}

export function youtubeCaptionOf(url: string): { videoId: string; key: string } | null {
  const match = /^youtube-caption:([\w-]{11}):([\w-]+)$/.exec(url);
  return match ? { videoId: match[1]!, key: match[2]! } : null;
}

/**
 * O que a preferência guardada pede: `auto` = português sozinho (do vídeo ou traduzido aqui);
 * uma legenda da lista; ou `off`.
 */
export function wantedCaption(saved: string, items: readonly PartySubtitle[]): 'auto' | 'off' | PartySubtitle {
  if (!saved) return 'off';
  if (isPortuguese(saved)) return 'auto';
  return items.find((item) => youtubeCaptionOf(item.url)?.key === saved)
    ?? items.find((item) => item.lang === languageOf(saved))
    ?? 'off';
}

/** O que guardar quando a pessoa escolhe no menu. */
export function captionPreference(url: string | undefined, translated: boolean): string {
  if (translated) return 'pt-BR';
  return url ? youtubeCaptionOf(url)?.key ?? '' : '';
}

/** `json3` do YouTube ou WebVTT. */
export function parseCaption(source: string): TimedText[] {
  if (!source.trimStart().startsWith('{')) return parseTimedText(source);
  let events: unknown;
  try {
    events = (JSON.parse(source) as { events?: unknown }).events;
  } catch {
    return [];
  }
  const cues: TimedText[] = [];
  for (const event of Array.isArray(events) ? events : []) {
    const { tStartMs, dDurationMs, aAppend, segs } = event as { tStartMs?: unknown; dDurationMs?: unknown; aAppend?: unknown; segs?: unknown };
    // `aAppend` só rola a linha na automática.
    if (aAppend || typeof tStartMs !== 'number' || typeof dDurationMs !== 'number' || !Array.isArray(segs)) continue;
    const text = segs.map((seg: { utf8?: unknown }) => (typeof seg?.utf8 === 'string' ? seg.utf8 : '')).join('').trim();
    if (text) cues.push({ start: tStartMs / 1000, end: (tStartMs + dDurationMs) / 1000, text });
  }
  cues.sort((a, b) => a.start - b.start);
  // Na automática, cada fala fica na tela até depois da seguinte começar: aqui, uma por vez.
  return cues.map((cue, index) => {
    const next = cues[index + 1];
    return next && next.start > cue.start && next.start < cue.end ? { ...cue, end: next.start } : cue;
  });
}
