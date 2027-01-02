import { invoke } from '@tauri-apps/api/core';
import type { StreamConfig } from './webrtc';

export interface CaptureSource {
  id: string;
  kind: 'window' | 'monitor';
  title: string;
  appName: string;
  width: number;
  height: number;
  thumbnail: string;
  /** Janela minimizada. A imagem só chega depois que ela volta para a tela. */
  minimized?: boolean;
}

export type CaptureQuality = '720' | '1080' | 'native';

export type NativeFpsMode = 'auto' | '30' | '60';

export interface NativeShareRequest {
  sourceId: string;
  kind: 'window' | 'monitor';
  quality: CaptureQuality;
  fps: 30 | 60;
  /** Transmissão nativa: automático com histerese, ou travado em 30/60. */
  fpsMode?: NativeFpsMode;
  captureAudio: boolean;
  /** `channel` limita a transmissão e a prévia ao canal de voz. */
  audience?: 'room' | 'channel';
}

/** Configurações → qualidade da transmissão nativa, que só tem 720p e 1080p. */
export function captureQualityFromSettings(resolution: string): '720' | '1080' {
  return resolution === '720p' ? '720' : '1080';
}

/** Teto de altura que o Rust recebe. */
export function nativeTargetHeight(quality: CaptureQuality): 720 | 1080 {
  return quality === '720' ? 720 : 1080;
}

export function streamConfigForShare(request: NativeShareRequest): StreamConfig {
  return {
    resolution: request.quality === '720' ? '720' : request.quality === '1080' ? '1080' : '2160',
    frameRate: request.fps,
    audio: request.captureAudio,
    audioMode: request.captureAudio ? 'system' : 'off',
    ...(request.audience ? { audience: request.audience === 'channel' ? 'channel' as const : 'room' as const } : {}),
  };
}

/**
 * Linux: abre o seletor do sistema e devolve o pedido com a fonte escolhida, ou `null` se a
 * pessoa cancelou. O número vale para uma transmissão ou uma troca.
 */
export async function pickSystemSource(options: NativeShareRequest): Promise<NativeShareRequest | null> {
  const picked = await invoke<{ id: string; kind: CaptureSource['kind'] } | null>('pick_native_source');
  return picked && { ...options, sourceId: picked.id, kind: picked.kind };
}

/** `showAll` desliga os filtros de overlay e de janela de ferramenta (opção "Mostrar todas as janelas"). */
export async function listCaptureSources(showAll = false): Promise<CaptureSource[]> {
  const sources = await invoke<CaptureSource[]>('list_capture_sources', { showAll });
  return sources.filter((source) => source.kind === 'window' || source.kind === 'monitor');
}

/** Sincroniza o nó relay nativo str0m (zero-transcoding) para a live informada. */
export async function syncNativeRelayNode(
  sharerId: string,
  parentId: string,
  childPeerIds: string[],
): Promise<void> {
  await invoke('sync_native_relay_node', { sharerId, parentId, childPeerIds });
}

export async function stopNativeRelayNode(sharerId: string): Promise<void> {
  await invoke('stop_native_relay_node', { sharerId });
}

export async function pushNativeRelaySignal(message: string): Promise<void> {
  await invoke('push_native_relay_signal', { message });
}

