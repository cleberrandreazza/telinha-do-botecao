import type { FileAudioTrack } from './audioTracks.ts';
import type { PartySubtitle } from './partyTypes.ts';
import { presentSubtitles } from './subtitleLabels.ts';

/** Faixa como o comando `native_mpv_tracks` devolve (track-list do mpv). */
export interface NativeMpvTrack {
  id: number;
  kind: 'audio' | 'sub' | string;
  lang: string | null;
  title: string | null;
  codec: string | null;
  channels: number | null;
  selected: boolean;
  external: boolean;
  externalFilename: string | null;
}

/** Legenda do menu: embutida no arquivo (`sid`) ou externa dos addons (`url`). */
export type NativeSubtitleOption = PartySubtitle & { sid: number | null };

const EMBEDDED_PREFIX = 'mpv-sid:';

/** Áudios do arquivo no formato do menu de áudio, e qual está tocando. */
export function nativeAudioMenu(tracks: NativeMpvTrack[]): { tracks: FileAudioTrack[]; ids: number[]; selected: number } {
  const audio = tracks.filter((track) => track.kind === 'audio');
  return {
    tracks: audio.map((track) => ({
      lang: track.lang || 'und',
      name: track.title || '',
      codec: (track.codec || '').toUpperCase(),
      channels: track.channels ?? 0,
      isDefault: track.selected,
      enabledAt: null,
      defaultAt: null,
    })),
    ids: audio.map((track) => track.id),
    selected: Math.max(0, audio.findIndex((track) => track.selected)),
  };
}

/**
 * Junta as legendas embutidas (primeiro, para não serem cortadas pelo limite por idioma)
 * com as dos addons. Uma externa já carregada no mpv vira a própria faixa do mpv.
 */
export function nativeSubtitleMenu(tracks: NativeMpvTrack[], external: PartySubtitle[]): { options: NativeSubtitleOption[]; selected: number } {
  const subs = tracks.filter((track) => track.kind === 'sub');
  const loaded = new Map(subs.filter((track) => track.external && track.externalFilename).map((track) => [track.externalFilename!, track]));
  const embedded = subs
    .filter((track) => !track.external)
    .map((track) => ({ lang: track.lang || 'und', label: track.title || track.lang || 'Legenda', url: `${EMBEDDED_PREFIX}${track.id}` }));
  const options = presentSubtitles([...embedded, ...external]).map((item) => ({
    ...item,
    sid: item.url.startsWith(EMBEDDED_PREFIX) ? Number(item.url.slice(EMBEDDED_PREFIX.length)) : loaded.get(item.url)?.id ?? null,
  }));
  const active = subs.find((track) => track.selected);
  const selected = active ? options.findIndex((option) => option.sid === active.id) : -1;
  return { options, selected };
}

/** Estado lido do mpv. `time_pos` em segundos. */
export interface NativeStatusShape {
  paused: boolean;
  time_pos: number | null;
  duration: number | null;
  eof_reached: boolean;
  buffering: boolean;
}

const quarter = (value: number | null) => (value === null ? null : Math.round(value * 4));

/** Igual para a tela: o tempo só conta a cada 0,25 s. Evita render a cada leitura do mpv. */
export function sameNativeStatus(a: NativeStatusShape | null, b: NativeStatusShape | null): boolean {
  if (!a || !b) return a === b;
  return a.paused === b.paused
    && a.eof_reached === b.eof_reached
    && a.buffering === b.buffering
    && quarter(a.duration) === quarter(b.duration)
    && quarter(a.time_pos) === quarter(b.time_pos);
}

/** Mesma lista de faixas (ordem, seleção e nomes). */
export function sameNativeTracks(a: NativeMpvTrack[], b: NativeMpvTrack[]): boolean {
  return a.length === b.length && a.every((track, index) => {
    const other = b[index];
    return Boolean(other)
      && track.id === other.id && track.kind === other.kind && track.selected === other.selected
      && track.lang === other.lang && track.title === other.title && track.codec === other.codec
      && track.channels === other.channels && track.external === other.external
      && track.externalFilename === other.externalFilename;
  });
}
