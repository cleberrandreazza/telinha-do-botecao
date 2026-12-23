import type { FileAudioTrack } from './audioTracks.ts';
import type { PartySubtitle } from './partyTypes.ts';
import { isBrazilianPortuguese, presentSubtitles } from './subtitleLabels.ts';

/** Faixa como o comando `native_mpv_tracks` devolve (track-list do mpv). */
export interface NativeMpvTrack {
  id: number;
  kind: 'audio' | 'sub' | string;
  lang: string | null;
  title: string | null;
  codec: string | null;
  channels: number | null;
  selected: boolean;
  /** O arquivo marca a faixa como do idioma original. */
  original?: boolean;
  /** Só placas e trechos em outra língua, não o filme todo. */
  forced?: boolean;
  external: boolean;
  externalFilename: string | null;
}

/** Legenda do menu: embutida no arquivo (`sid`) ou externa dos addons (`url`). */
export type NativeSubtitleOption = PartySubtitle & { sid: number | null };

const EMBEDDED_PREFIX = 'mpv-sid:';

/** Entrada do menu para a legenda pt-BR traduzida neste PC. */
export const TRANSLATED_SUBTITLE_URL = 'telinha:pt-br';

/** O arquivo já traz pt-BR do filme todo? Faixa "forçada" (só placas) não conta. */
export function ownBrazilianSubtitle(tracks: readonly NativeMpvTrack[]): NativeMpvTrack | null {
  return tracks.find((track) => track.kind === 'sub' && !track.external && !track.forced && !/forced|for[çc]ad/i.test(track.title ?? '')
    && isBrazilianPortuguese(track.lang ?? '', track.title ?? undefined)) ?? null;
}

/** Formato da legenda do arquivo, com o nome que as pessoas conhecem. */
const SUB_CODECS: Record<string, string> = {
  subrip: 'SRT', srt: 'SRT', ass: 'ASS', ssa: 'SSA', webvtt: 'VTT', mov_text: 'MP4',
  hdmv_pgs_subtitle: 'PGS', pgssub: 'PGS', dvd_subtitle: 'VobSub', dvb_subtitle: 'DVB',
};

/** Detalhe da faixa do arquivo no menu: "Faixa 3 · SRT · Forced". */
function embeddedDetail(track: NativeMpvTrack): string {
  const codec = track.codec ? SUB_CODECS[track.codec.toLowerCase()] ?? track.codec.toUpperCase() : '';
  return [`Faixa ${track.id}`, codec, track.title?.trim() ?? ''].filter(Boolean).join(' · ').slice(0, 60);
}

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
      original: track.original === true,
    })),
    ids: audio.map((track) => track.id),
    selected: Math.max(0, audio.findIndex((track) => track.selected)),
  };
}

/**
 * Junta as legendas: a traduzida neste PC primeiro, depois as do arquivo (antes das baixadas,
 * para não serem cortadas pelo limite por idioma) e as dos addons. Uma externa já carregada
 * no mpv vira a própria faixa do mpv.
 *
 * `aliases`: cópia local (127.0.0.1) → URL do addon. A legenda baixada uma vez pelo app entra
 * no mpv pela cópia local, e o menu continua reconhecendo pela URL do addon.
 */
export function nativeSubtitleMenu(
  tracks: NativeMpvTrack[],
  external: PartySubtitle[],
  aliases?: ReadonlyMap<string, string>,
): { options: NativeSubtitleOption[]; selected: number } {
  const subs = tracks.filter((track) => track.kind === 'sub');
  const loaded = new Map(subs.filter((track) => track.external && track.externalFilename)
    .map((track) => [aliases?.get(track.externalFilename!) ?? track.externalFilename!, track]));
  const embedded = subs
    .filter((track) => !track.external)
    .map((track) => ({ lang: track.lang || 'und', label: track.title || track.lang || 'Legenda', url: `${EMBEDDED_PREFIX}${track.id}`, embedded: embeddedDetail(track) }));
  const options = presentSubtitles([
    ...external.filter((item) => item.translated !== undefined),
    ...embedded,
    ...external.filter((item) => item.translated === undefined),
  ]).map((item) => ({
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
  /** Até onde o mpv já tem dados à frente (s); ausente/null quando não diz. */
  cache_end?: number | null;
}

const quarter = (value: number | null) => (value === null ? null : Math.round(value * 4));

/** Igual para a tela: o tempo só conta a cada 0,25 s. Evita render a cada leitura do mpv. */
export function sameNativeStatus(a: NativeStatusShape | null, b: NativeStatusShape | null): boolean {
  if (!a || !b) return a === b;
  return a.paused === b.paused
    && a.eof_reached === b.eof_reached
    && a.buffering === b.buffering
    && quarter(a.duration) === quarter(b.duration)
    && quarter(a.time_pos) === quarter(b.time_pos)
    // O carregado redesenha a cada 1 s (também com o vídeo pausado, enquanto carrega).
    && Math.round(a.cache_end ?? -1) === Math.round(b.cache_end ?? -1);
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
