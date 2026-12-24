import { invoke } from '@tauri-apps/api/core';
import type { PartySubtitle } from './partyTypes';
import type { PartyLocalStatus } from './localStatus';
import { loadPartyTorrentSettings } from './torrentSettings';
import { torrentSubtitles, type TorrentFiles } from './torrentSubtitles';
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
  /** Fases da abertura no motor local (ms desde o pedido). */
  timings?: {
    engineMs?: number | null;
    metadataMs?: number | null;
    metadataFromCache?: boolean | null;
    filesReadyMs?: number | null;
    downloadStartedMs?: number | null;
    readyMs: number;
    engineWarm?: boolean | null;
    sharedEngine?: boolean | null;
  };
}

/** Liga o motor BitTorrent (e o DHT) antes de a pessoa escolher a fonte. Só no desktop. */
export function partyTorrentWarmup(): Promise<void> {
  return invoke<void>('party_torrent_warmup');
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

/** Legendas que vêm no mesmo torrent do vídeo. Só a lista: cada uma baixa por `partyLocalSubtitle`. */
export async function partyTorrentSubtitles(playbackUrl: string): Promise<PartySubtitle[]> {
  const token = partyLocalToken(playbackUrl);
  if (!isTauriDesktop() || !token) return [];
  const found = await invoke<TorrentFiles | null>('party_local_torrent_files', { token }).catch(() => null);
  return found ? torrentSubtitles(found) : [];
}

/**
 * Apaga o arquivo da sessão atual (fechar o player ou sair da sessão) e cancela
 * um início pendente. Com `playbackUrl`, para só aquela sessão (início obsoleto),
 * sem derrubar a atual.
 */
export function partyLocalStop(playbackUrl?: string): Promise<void> {
  if (!isTauriDesktop()) return Promise.resolve();
  const token = playbackUrl ? partyLocalToken(playbackUrl) : null;
  if (playbackUrl && !token) return Promise.resolve();
  return invoke('party_local_stop', { token }).then(() => undefined).catch(() => undefined);
}

/** Peers e progresso do torrent da sessão `playbackUrl`. `null` fora do desktop ou sem sessão. */
export function partyLocalStatus(playbackUrl: string): Promise<PartyLocalStatus | null> {
  if (!isTauriDesktop()) return Promise.resolve(null);
  const token = partyLocalToken(playbackUrl);
  if (!token) return Promise.resolve(null);
  return invoke<PartyLocalStatus | null>('party_local_status', { token }).catch(() => null);
}

/** Token da sessão local em `http://127.0.0.1:{porta}/m/{token}`. */
export function partyLocalToken(playbackUrl: string): string | null {
  return /\/m\/([0-9a-f]{16,64})(?:[/?#]|$)/i.exec(playbackUrl)?.[1] ?? null;
}

/** Início substituído por outro mais novo (ou cancelado pela saída). Não é erro para mostrar. */
export function partyLocalSuperseded(error: unknown): boolean {
  return error === 'party-local-superseded' || (error instanceof Error && error.message === 'party-local-superseded');
}

/** Apaga a pasta de cache (sair da sala). */
export function partyLocalClear(): Promise<void> {
  if (!isTauriDesktop()) return Promise.resolve();
  return invoke('party_local_clear').then(() => undefined).catch(() => undefined);
}
