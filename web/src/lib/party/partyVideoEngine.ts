import videojs from 'video.js';
import type Player from 'video.js/dist/types/player';

interface QualityLevelList {
  length: number;
  on(type: string, listener: () => void): void;
  off(type: string, listener: () => void): void;
}

/** O Video.js toca o arquivo. A barra, o cabeçalho e os menus continuam os do app. */
export type PartyVideoPlayer = Player & {
  qualityLevels?: () => QualityLevelList;
};

interface VhsXhrOptions {
  uri?: string;
}

interface VhsHandler {
  xhr: {
    onRequest(callback: (options: VhsXhrOptions) => VhsXhrOptions | undefined): void;
    offRequest(callback: (options: VhsXhrOptions) => VhsXhrOptions | undefined): void;
  };
  playlists?: {
    media?: () => { endList?: boolean } | null | undefined;
  };
}

export function videoSourceType(url: string): string | undefined {
  const path = url.split('#')[0]?.toLowerCase() ?? '';
  const file = path.split('?')[0] ?? '';
  if (path.includes('.m3u8')) return 'application/x-mpegURL';
  if (file.endsWith('.mp4') || file.endsWith('.m4v')) return 'video/mp4';
  if (file.endsWith('.webm')) return 'video/webm';
  if (file.endsWith('.mkv')) return 'video/x-matroska';
  if (file.endsWith('.mov')) return 'video/quicktime';
  if (file.endsWith('.mpd') || path.includes('.mpd')) return 'application/dash+xml';
  return undefined;
}

export function createPartyVideo(mount: HTMLElement): PartyVideoPlayer {
  const element = document.createElement('video-js');
  element.classList.add('vjs-fill');
  element.setAttribute('playsinline', '');
  mount.appendChild(element);
  return videojs(element, {
    controls: false,
    autoplay: false,
    preload: 'auto',
    fill: true,
    bigPlayButton: false,
    loadingSpinner: false,
    errorDisplay: false,
    controlBar: false,
    textTrackSettings: false,
    userActions: { click: false, doubleClick: false, hotkeys: false },
    html5: {
      vhs: { overrideNative: true },
      nativeTextTracks: true,
      nativeAudioTracks: true,
    },
  }) as PartyVideoPlayer;
}

export function partyVideoElement(player: Player): HTMLVideoElement | null {
  const node = player.el()?.querySelector('video');
  return node instanceof HTMLVideoElement ? node : null;
}

export function partyVhs(player: Player): VhsHandler | null {
  const tech = player.tech(true) as { vhs?: VhsHandler };
  return tech.vhs ?? null;
}

export function partySource(url: string): { src: string; type?: string } {
  const type = videoSourceType(url);
  return type ? { src: url, type } : { src: url };
}

interface ReadableLevel {
  height?: number;
  bitrate?: number;
  enabled: boolean;
}

function levelAt(list: QualityLevelList, index: number): ReadableLevel | undefined {
  return (list as unknown as ArrayLike<ReadableLevel>)[index];
}

export function readQualityLevels(player: PartyVideoPlayer): Array<{ index: number; label: string }> {
  const list = player.qualityLevels?.();
  if (!list) return [];
  const levels: Array<{ index: number; label: string }> = [];
  for (let index = 0; index < list.length; index += 1) {
    const level = levelAt(list, index);
    if (!level) continue;
    const label = level.height ? `${level.height}p` : `${Math.round((level.bitrate || 0) / 1000)} kbps`;
    levels.push({ index, label });
  }
  return levels;
}

export function selectQualityLevel(player: PartyVideoPlayer, index: number): void {
  const list = player.qualityLevels?.();
  if (!list) return;
  for (let levelIndex = 0; levelIndex < list.length; levelIndex += 1) {
    const level = levelAt(list, levelIndex);
    if (level) level.enabled = index < 0 || levelIndex === index;
  }
}

interface ListedAudioTrack {
  language?: string;
  label?: string;
  enabled: boolean;
}

function tracksOf<T>(list: { length: number }): T[] {
  return Array.from(list as unknown as ArrayLike<T>);
}

export function selectAudioTrack(player: Player, index: number): void {
  tracksOf<ListedAudioTrack>(player.audioTracks()).forEach((track, trackIndex) => {
    if (track) track.enabled = trackIndex === index;
  });
}

export function selectManifestSubtitle(player: Player, index: number): void {
  tracksOf<TextTrack & { partyExternal?: boolean }>(player.textTracks()).forEach((track, trackIndex) => {
    if (!track || track.partyExternal) return;
    if (track.kind !== 'subtitles' && track.kind !== 'captions') return;
    track.mode = trackIndex === index ? 'showing' : 'disabled';
  });
}

export function manifestSubtitles(player: Player): Array<{ index: number; label: string }> {
  const list: Array<{ index: number; label: string }> = [];
  tracksOf<TextTrack & { partyExternal?: boolean }>(player.textTracks()).forEach((track, index) => {
    if (!track || track.partyExternal) return;
    if (track.kind !== 'subtitles' && track.kind !== 'captions') return;
    list.push({ index, label: track.label || track.language || `Legenda ${list.length + 1}` });
  });
  return list;
}

export function hlsPlaylistIsLive(player: Player): boolean {
  const media = partyVhs(player)?.playlists?.media?.();
  return Boolean(media && media.endList === false);
}
