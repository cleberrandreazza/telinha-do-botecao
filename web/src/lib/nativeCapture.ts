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
}


export function streamConfigForShare(request: NativeShareRequest): StreamConfig {
  return {
    resolution: request.quality === '720' ? '720' : request.quality === '1080' ? '1080' : '2160',
    frameRate: request.fps,
    audio: request.captureAudio,
    audioMode: request.captureAudio ? 'system' : 'off',
  };
}

export async function listCaptureSources(): Promise<CaptureSource[]> {
  const sources = await invoke<CaptureSource[]>('list_capture_sources');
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

