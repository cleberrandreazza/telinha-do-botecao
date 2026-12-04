import { invoke } from '@tauri-apps/api/core';
import type { PartySubtitle } from './partyTypes';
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
}

/** Abre http://127.0.0.1 com Range. No site não existe esse servidor. */
export function partyLocalStart(request: PartyLocalStartRequest): Promise<PartyLocalStarted> {
  return invoke<PartyLocalStarted>('party_local_start', { request });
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
