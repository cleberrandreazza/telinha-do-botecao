import { invoke } from '@tauri-apps/api/core';
import { partyLocalSubtitle } from './partyLocal';
import type { PartySubtitle } from './partyTypes';
import { parseTimedText, type TimedText } from './subtitleTranslation';
import { parseCaption, youtubeCaptionOf } from './youtubeCaptions';

/** Falas de uma legenda da lista: do YouTube, do torrent ou de um addon. */
export async function readSubtitle(item: PartySubtitle): Promise<TimedText[]> {
  const caption = youtubeCaptionOf(item.url);
  if (caption) return parseCaption(await invoke<string>('youtube_mpv_caption', caption));
  const response = await fetch((await partyLocalSubtitle(item)).url);
  return response.ok ? parseTimedText(await response.text()) : [];
}
