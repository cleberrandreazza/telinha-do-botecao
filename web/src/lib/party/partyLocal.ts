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
