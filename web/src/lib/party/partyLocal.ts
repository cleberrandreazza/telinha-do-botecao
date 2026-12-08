import { invoke } from '@tauri-apps/api/core';
import type { PartySubtitle } from './partyTypes';
import { loadPartyTorrentSettings } from './torrentSettings';
import { isTauriDesktop } from '../utils';

export interface PartyLocalStartRequest {
  url?: string;
  infoHash?: string;
  fileIdx?: number;
  subtitles?: PartySubtitle[];
  /** IP de loopback ou rede privada escolhido por quem abriu a fonte. */
  allowLocal?: boolean;
}

export interface PartyLocalStarted {
  playbackUrl: string;
  infoHash: string;
  fileIdx: number;
  subtitles: PartySubtitle[];
  /** MIME type of the served media. For torrent playbacks, this mirrors
   * the MIME derived from the original torrent filename extension. For
   * HTTP sources, it is inferred from the URL (``video/webm`` or
   * ``video/mp4``). */
  mimeType: string;
}

/** Abre http://127.0.0.1 com Range. No site não existe esse servidor. */
export function partyLocalStart(request: PartyLocalStartRequest): Promise<PartyLocalStarted> {
  const torrent = loadPartyTorrentSettings();
  return invoke<PartyLocalStarted>('party_local_start', {
    request: {
      ...request,
      ...(torrent.dir ? { saveDir: torrent.dir } : {}),
      keepDownload: torrent.keep,
    },
  });
}

/** Seletor nativo da pasta onde os torrents ficam. Cancelar devolve null. */
export function partyPickTorrentDir(): Promise<string | null> {
  return invoke<string | null>('party_pick_torrent_dir');
}

/** Abre no explorador a pasta escolhida, ou a de cache quando nenhuma foi escolhida. */
export function partyOpenTorrentDir(saveDir: string): Promise<void> {
  return invoke('party_open_torrent_dir', { saveDir: saveDir || null });
}

/** Apaga o cache do aplicativo. A pasta escolhida pelo usuário permanece. */
export function partyClearTorrentCache(): Promise<void> {
  return invoke('party_clear_torrent_cache');
}

/** Troca a faixa de áudio do arquivo local. Os offsets são os flags do MKV. */
export function partyLocalAudioFlags(flags: Array<{ offset: number; value: number }>): Promise<void> {
  return invoke('party_local_audio_flags', { flags });
}

/** Baixa uma legenda da lista para 127.0.0.1. A lista em si não é baixada na abertura. */
export function partyLocalSubtitle(subtitle: PartySubtitle): Promise<PartySubtitle> {
  return invoke<PartySubtitle>('party_local_subtitle', {
    request: { url: subtitle.url, lang: subtitle.lang, label: subtitle.label },
  });
}

/** Apaga o arquivo da sessão atual (fechar o player ou sair da sessão). */
export function partyLocalStop(): Promise<void> {
  if (!isTauriDesktop()) return Promise.resolve();
  return invoke('party_local_stop').then(() => undefined).catch(() => undefined);
}

/** Apaga a pasta de cache (sair da sala). */
export function partyLocalClear(): Promise<void> {
  if (!isTauriDesktop()) return Promise.resolve();
  return invoke('party_local_clear').then(() => undefined).catch(() => undefined);
}
