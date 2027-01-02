/**
 * Legendas de texto dentro do MKV, para o menu do player web no app Linux.
 * Parte pura: montar as opções do menu, a URL interna (`mkv-sub:<faixa>`) e
 * decidir o próximo trecho a ler.
 */
import type { PartySubtitle } from './partyTypes.ts';
import { isBrazilianPortuguese } from './subtitleLabels.ts';
import { addSpan, coveredUntil, PARTIAL, type EmbeddedSubtitleTrack, type TimedText } from './subtitleTranslation.ts';

const EMBEDDED_PREFIX = 'mkv-sub:';

/** Trecho lido por pedido, em segundos, e quanto à frente da posição vale ler. */
export const EMBEDDED_CHUNK_SECONDS = 60;
export const EMBEDDED_AHEAD_SECONDS = 120;
/** Nada pronto ainda: tenta de novo depois disto. */
export const EMBEDDED_RETRY_MS = 3_000;

/** Nomes do Matroska (`S_TEXT/UTF8`), sem o prefixo. */
const CODECS: Record<string, string> = { UTF8: 'SRT', ASCII: 'SRT', WEBVTT: 'VTT' };
const FORCED = 'Forçada';

export function embeddedSubtitleUrl(number: number): string {
  return `${EMBEDDED_PREFIX}${number}`;
}

export function isEmbeddedSubtitleUrl(url: string): boolean {
  return url.startsWith(EMBEDDED_PREFIX);
}

/** Número da faixa na URL interna; `null` quando não é uma embutida. */
export function embeddedTrackNumber(url: string): number | null {
  if (!isEmbeddedSubtitleUrl(url)) return null;
  const number = Number(url.slice(EMBEDDED_PREFIX.length));
  return Number.isFinite(number) ? number : null;
}

/** Só placas e trechos em outra língua: fica no menu, mas não entra sozinha. */
function isPartial(track: EmbeddedSubtitleTrack): boolean {
  return track.forced || PARTIAL.test(track.name);
}

export function isPartialOption(option: { embedded?: string }): boolean {
  return option.embedded?.includes(` · ${FORCED}`) ?? false;
}

function detail(track: EmbeddedSubtitleTrack): string {
  const kind = track.codec.toUpperCase().replace(/^S_(TEXT\/)?/, '');
  return [`Faixa ${track.number}`, CODECS[kind] ?? kind, isPartial(track) ? FORCED : '', track.name?.trim() ?? ''].filter(Boolean).join(' · ').slice(0, 60);
}

/** Faixas de texto do MKV, as completas antes das forçadas. Legenda em imagem fica de fora. */
export function embeddedSubtitleTracks(tracks: readonly EmbeddedSubtitleTrack[]): PartySubtitle[] {
  return tracks
    .filter((track) => track.text)
    .sort((a, b) => Number(isPartial(a)) - Number(isPartial(b)))
    .map((track) => ({
      // O arquivo costuma dizer só `por` e deixar o Brasil no nome da faixa.
      lang: isBrazilianPortuguese(track.lang, track.name) ? 'pob' : track.lang || 'und',
      label: track.name?.trim() || track.lang || 'Legenda',
      url: embeddedSubtitleUrl(track.number),
      embedded: detail(track),
    }));
}

/**
 * Próximo trecho a ler: a partir de onde ainda falta, até 60 s à frente e
 * sem passar de 120 s adiante da posição atual. `null` = nada a pedir agora.
 */
export function nextEmbeddedRequest(
  spans: ReadonlyArray<readonly [number, number]>,
  position: number,
  duration: number,
  chunk = EMBEDDED_CHUNK_SECONDS,
  ahead = EMBEDDED_AHEAD_SECONDS,
): [number, number] | null {
  if (!(duration > 0)) return null;
  const from = coveredUntil(spans, Math.max(0, position));
  if (from >= duration - 0.05) return null;
  if (from >= position + ahead) return null;
  const to = Math.min(duration, from + chunk);
  return to - from > 0.05 ? [from, to] : null;
}

/** Texto para a tela: sem comandos de ASS e sem linha vazia, que cortaria a fala no WebVTT. */
export function displayText(raw: string): string {
  return raw
    .replace(/\{[^}]*\}/g, '')
    .replace(/\\[Nn]/g, '\n')
    .replace(/\\h/g, ' ')
    .split(/\r?\n/).map((line) => line.trim()).filter(Boolean).join('\n');
}

/**
 * A lista mudou (as do arquivo chegam depois e entram antes das baixadas): posição nova da
 * legenda que estava escolhida. Sem ela na lista, fica como está.
 */
export function followChosen(index: number, url: string | null, options: readonly { url: string }[]): number {
  if (index < 0 || url === null || options[index]?.url === url) return index;
  const moved = options.findIndex((option) => option.url === url);
  return moved < 0 ? index : moved;
}

/** Junta as falas já lidas, sem repetir e em ordem de horário. */
export function mergeEmbeddedCues(existing: readonly TimedText[], incoming: readonly TimedText[]): TimedText[] {
  const map = new Map<string, TimedText>();
  for (const cue of [...existing, ...incoming]) {
    const text = displayText(cue.text);
    if (!text) continue;
    const key = `${cue.start}|${cue.end}|${text}`;
    if (!map.has(key)) map.set(key, { ...cue, text });
  }
  return [...map.values()].sort((a, b) => a.start - b.start || a.end - b.end);
}

/** Marca o trecho lido como coberto. Reexportado para o hook não duplicar a regra. */
export function markEmbeddedRead(spans: ReadonlyArray<readonly [number, number]>, from: number, to: number): Array<[number, number]> {
  return addSpan(spans, from, to);
}
