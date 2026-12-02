import type { AudioMode } from './diagnostics/audio';

export type SettingsResolution = '2160p' | '1080p' | '720p' | '480p';
export type SettingsFps = 60 | 30 | 15 | 5;

export interface ShareSettingsShape {
  resolution: SettingsResolution;
  fps: SettingsFps;
  audioMode: AudioMode;
  nativeStream: boolean;
}

export const NATIVE_BETA_RESOLUTIONS: SettingsResolution[] = ['1080p', '720p'];

export function normalizeSettingsForSave<T extends ShareSettingsShape>(settings: T, desktop: boolean): T {
  const nativeOn = desktop && settings.nativeStream;
  if (!nativeOn) return settings;
  const next = { ...settings, fps: 30 as SettingsFps };
  if (!NATIVE_BETA_RESOLUTIONS.includes(next.resolution)) {
    next.resolution = '1080p';
  }
  if (next.audioMode === 'source') {
    next.audioMode = 'system';
  }
  return next;
}