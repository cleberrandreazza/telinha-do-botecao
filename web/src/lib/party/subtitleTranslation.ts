/**
 * Legenda em português traduzida no PC (inglês → pt-BR). Parte pura: escolher a legenda em
 * inglês, limpar o texto, juntar frases partidas em várias legendas, devolver cada pedaço ao
 * seu horário e montar o SRT. O motor e a leitura do MKV ficam no Rust.
 */
import { subtitleLanguageKey } from './subtitleLabels.ts';

export interface TimedText {
  start: number;
  end: number;
  text: string;
}

/** Faixa como o comando `embedded_subtitles_open` devolve. */
export interface EmbeddedSubtitleTrack {
  number: number;
  lang: string;
  name: string;
  codec: string;
  text: boolean;
  forced: boolean;
  hearing_impaired: boolean;
  indexed: number;
}

const COMMENTARY = /comment|coment[áa]rio|trivia/i;
export const PARTIAL = /forced|for[çc]ad|signs?\b|songs?\b|lyrics|karaoke/i;
const SDH = /\bsdh\b|\bcc\b|hearing|closed/i;

function base(lang: string): string {
  return subtitleLanguageKey(lang).split('-')[0] ?? '';
}

/** Faixas de texto que servem de fonte, da melhor para a pior. */
function fullTextTracks(tracks: readonly EmbeddedSubtitleTrack[]): EmbeddedSubtitleTrack[] {
  const longest = Math.max(0, ...tracks.map((track) => track.indexed));
  return tracks
    .filter((track) => track.text && !track.forced && !COMMENTARY.test(track.name) && !PARTIAL.test(track.name))
    // Bem menor que as outras: só placas e trechos em outra língua.
    .filter((track) => track.indexed === 0 || track.indexed >= longest * 0.3)
    .sort((a, b) => sdhRank(a) - sdhRank(b) || b.indexed - a.indexed);
}

/** Legenda para surdos traz sons e nomes: dá para limpar, mas a comum é melhor. */
function sdhRank(track: EmbeddedSubtitleTrack): number {
  return track.hearing_impaired || SDH.test(track.name) ? 1 : 0;
}

/** A legenda em inglês do próprio arquivo, em texto. */
export function pickEnglishTrack(tracks: readonly EmbeddedSubtitleTrack[]): EmbeddedSubtitleTrack | null {
  return fullTextTracks(tracks).find((track) => base(track.lang) === 'en') ?? null;
}

/** Faixas sem idioma marcado: podem ser inglês, só lendo para saber. */
export function unlabelledTracks(tracks: readonly EmbeddedSubtitleTrack[]): EmbeddedSubtitleTrack[] {
  return fullTextTracks(tracks).filter((track) => ['', 'und', 'mis', 'zxx'].includes(base(track.lang)));
}

/** Faixa com a linha do tempo mais completa, em qualquer idioma ou formato, para alinhar a baixada. */
export function pickReferenceTrack(tracks: readonly EmbeddedSubtitleTrack[]): EmbeddedSubtitleTrack | null {
  return [...tracks]
    .filter((track) => track.indexed >= 100 && !COMMENTARY.test(track.name))
    .sort((a, b) => b.indexed - a.indexed)[0] ?? null;
}

const ENGLISH_WORDS = new Set('the you and to is it that what of in we i not this are for on have do no your he she was with be me my just know don\'t it\'s i\'m'.split(' '));

/** `null` quando ainda há texto de menos para dizer. */
export function looksEnglish(lines: readonly string[]): boolean | null {
  const words = lines.join(' ').toLowerCase().match(/[\p{L}']+/gu) ?? [];
  if (words.length < 40) return null;
  return words.filter((word) => ENGLISH_WORDS.has(word)).length / words.length >= 0.22;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', lrm: '', rlm: '' };
const CREDITS = /opensubtitles|subtitles? by|synced? (and|&) corrected|corrected by|captioned by|captions? by|advertise your product|support us and become|www\.|https?:\/\/|\.(com|org|net)\b|addic7ed|yts\b|yify/i;

/**
 * Tira marcação, sons entre colchetes e o nome de quem fala. Devolve uma entrada por pessoa
 * falando: com duas na mesma legenda, o modelo traduzia só a primeira.
 */
export function cleanCue(raw: string): string[] {
  const text = raw
    .replace(/\r/g, '')
    .replace(/\{[^}]*\}/g, '')
    .replace(/\\[Nn]/g, '\n')
    .replace(/\\h/g, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#?\w+);/g, (whole, name: string) => ENTITIES[name.toLowerCase()] ?? whole)
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/[♪♫#]+/g, ' ♪ ');
  if (CREDITS.test(text)) return [];
  const turns: string[] = [];
  for (const line of text.split('\n')) {
    const dash = /^\s*[-–—]\s*(?=\S)/.exec(line);
    // Nome em maiúsculas antes da fala ("MAN:", "SARAH CONNOR:").
    const body = line.slice(dash?.[0].length ?? 0).replace(/^\s*[A-Z][A-Z0-9 .'#-]{1,30}:\s*/, '').replace(/\s+/g, ' ').trim();
    if (!/[\p{L}\p{N}]/u.test(body)) continue;
    if (dash || turns.length === 0) turns.push(body);
    else turns[turns.length - 1] += ` ${body}`;
  }
  return turns.map((turn) => uncapitalize(turn.replace(/(♪\s*)+/g, '♪ ').trim()));
}

/** Frase inteira em maiúsculas (placas): o modelo traduz melhor em caixa normal. */
function uncapitalize(text: string): string {
  const letters = text.replace(/[^\p{L}]/gu, '');
  if (letters.length < 6 || letters !== letters.toUpperCase() || !/\s/.test(text)) return text;
  const lower = text.toLowerCase().replace(/\bi\b/g, 'I');
  return lower.replace(/\p{L}/u, (letter) => letter.toUpperCase());
}

const ABBREVIATION = /\b(mr|mrs|ms|dr|st|jr|sr|prof|sgt|lt|col|gen|capt|vs|no|[a-z])\.$/i;

/** O modelo é de uma frase por vez: com duas, às vezes engole a segunda. */
export function splitSentences(text: string): string[] {
  const out: string[] = [];
  let current = '';
  for (const part of text.split(/(?<=[.?!…]["'”’)]?)\s+(?=["'“‘(♪]*[\p{Lu}\p{N}])/u)) {
    current = current ? `${current} ${part}` : part;
    if (ABBREVIATION.test(current)) continue;
    out.push(current);
    current = '';
  }
  if (current) out.push(current);
  return out;
}

/** Trecho traduzido junto: uma legenda, ou várias quando a frase atravessa. */
export interface TranslationUnit {
  cues: Array<{ start: number; end: number; turns: string[] }>;
  /** Frases na ordem em que vão ao tradutor. */
  sentences: string[];
}

const MAX_JOINED_CUES = 4;
const MAX_JOINED_CHARS = 220;
const MAX_JOIN_GAP = 1.5;

function continues(before: string, after: string): boolean {
  if (/[.?!:"”♪]$/.test(before) || /(\.\.\.|…|--|—)$/.test(before) || after.startsWith('♪')) return false;
  // Sem ponto no fim: segue se a próxima começa em minúscula ou se parou numa vírgula.
  return /^["'“‘]?(\p{Ll}|I\b)/u.test(after) || /,$/.test(before);
}

/**
 * Agrupa as legendas em frases. `open` = a última pode continuar na próxima legenda, que
 * ainda não foi lida: quem chama espera por ela, se der tempo.
 */
export function planUnits(cues: readonly TimedText[]): { units: TranslationUnit[]; open: boolean } {
  const units: TranslationUnit[] = [];
  let open = false;
  for (const cue of cues) {
    const turns = cleanCue(cue.text);
    if (turns.length === 0) continue;
    const entry = { start: cue.start, end: cue.end, turns };
    const last = units[units.length - 1];
    const previous = last?.cues[last.cues.length - 1];
    const joined = last ? last.cues.reduce((sum, item) => sum + item.turns.join(' ').length, 0) : 0;
    if (last && previous && previous.turns.length === 1 && turns.length === 1
      && last.cues.length < MAX_JOINED_CUES && joined + turns[0]!.length <= MAX_JOINED_CHARS
      && cue.start - previous.end <= MAX_JOIN_GAP && continues(previous.turns[0]!, turns[0]!)) {
      last.cues.push(entry);
    } else {
      units.push({ cues: [entry], sentences: [] });
    }
    open = turns.length === 1 && continues(turns[0]!, 'a');
  }
  for (const unit of units) {
    unit.sentences = unit.cues.length > 1
      ? splitSentences(unit.cues.map((cue) => cue.turns[0]).join(' '))
      : unit.cues[0]!.turns.flatMap(splitSentences);
  }
  return { units, open };
}

/** `[i]` = tamanho das `i` primeiras palavras juntas com um espaço. */
function joinedLengths(words: readonly string[]): number[] {
  const lengths = [0];
  for (const word of words) lengths.push(lengths[lengths.length - 1]! + (lengths.length > 1 ? 1 : 0) + word.length);
  return lengths;
}

/** Parte o texto em pedaços proporcionais aos pesos, sem cortar palavra. */
export function splitByWeight(text: string, weights: readonly number[]): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const total = weights.reduce((sum, weight) => sum + weight, 0) || 1;
  const lengths = joinedLengths(words);
  const parts: string[] = [];
  let from = 0;
  let share = 0;
  for (let index = 0; index < weights.length - 1; index += 1) {
    share += weights[index]!;
    const target = (text.length * share) / total;
    const maxTo = words.length - (weights.length - 1 - index);
    let best = Math.min(from + 1, Math.max(from, maxTo));
    let bestCost = Number.POSITIVE_INFINITY;
    for (let to = from + 1; to <= maxTo; to += 1) {
      const length = lengths[to]!;
      // Depois de vírgula ou ponto a quebra soa natural: vale uns 12 caracteres de desvio.
      const cost = Math.abs(length - target) - (/[,.;:?!…]$/.test(words[to - 1]!) ? 12 : 0);
      if (cost < bestCost) { best = to; bestCost = cost; }
    }
    parts.push(words.slice(from, best).join(' '));
    from = best;
  }
  parts.push(words.slice(from).join(' '));
  return parts;
}

/** Quebra em até duas linhas parecidas. */
export function wrapLines(text: string, width = 42): string {
  if (text.length <= width) return text;
  const words = text.split(' ');
  let best = text;
  let bestCost = Number.POSITIVE_INFINITY;
  let bestAt = 0;
  const lengths = joinedLengths(words);
  const all = lengths[words.length]!;
  for (let at = 1; at < words.length; at += 1) {
    const cost = Math.max(lengths[at]!, all - lengths[at]! - 1);
    if (cost < bestCost) { bestAt = at; bestCost = cost; }
  }
  if (bestAt > 0) best = `${words.slice(0, bestAt).join(' ')}\n${words.slice(bestAt).join(' ')}`;
  return best;
}

function tidy(text: string): string {
  return text.replace(/⁇/g, '').replace(/\s+/g, ' ').replace(/\s+([,.?!…])/g, '$1').trim();
}

/** Devolve a tradução às legendas da unidade, cada uma no seu horário. */
export function placeUnit(unit: TranslationUnit, translated: readonly string[]): TimedText[] {
  // Tradução vazia (acontece com sons e siglas): mostra o original, melhor do que sumir.
  const lines = unit.sentences.map((sentence, index) => tidy(translated[index] ?? '') || sentence);
  if (unit.cues.length > 1) {
    const parts = splitByWeight(lines.join(' '), unit.cues.map((cue) => cue.turns[0]!.length));
    return unit.cues
      .map((cue, index) => ({ start: cue.start, end: cue.end, text: wrapLines(parts[index] ?? '') }))
      .filter((cue) => cue.text);
  }
  const cue = unit.cues[0]!;
  let at = 0;
  const turns = cue.turns.map((turn) => {
    const count = splitSentences(turn).length;
    const text = lines.slice(at, at + count).join(' ');
    at += count;
    return text;
  });
  return [{ start: cue.start, end: cue.end, text: turns.length > 1 ? turns.map((turn) => `- ${turn}`).join('\n') : wrapLines(turns[0]!) }];
}

function stamp(seconds: number): string {
  const ms = Number.isFinite(seconds) ? Math.max(0, Math.round(seconds * 1000)) : 0;
  const pad = (value: number, size = 2) => String(value).padStart(size, '0');
  return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
}

export function toSrt(cues: readonly TimedText[]): string {
  return [...cues]
    .sort((a, b) => a.start - b.start)
    .map((cue, index) => `${index + 1}\n${stamp(cue.start)} --> ${stamp(Math.max(cue.end, cue.start + 0.3))}\n${cue.text}\n`)
    .join('\n');
}

function parseTime(text: string): number | null {
  const match = /^\s*(?:(\d+):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})/.exec(text);
  if (!match) return null;
  return Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number(match[4]!.padEnd(3, '0')) / 1000;
}

/** SRT ou WebVTT com o texto das falas. */
export function parseTimedText(source: string): TimedText[] {
  const cues: TimedText[] = [];
  for (const block of source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split(/\n{2,}/)) {
    const lines = block.split('\n');
    const at = lines.findIndex((line) => line.includes('-->'));
    if (at < 0) continue;
    const [from = '', to = ''] = lines[at]!.split('-->');
    const start = parseTime(from);
    const end = parseTime(to);
    const text = lines.slice(at + 1).join('\n').trim();
    if (start === null || end === null || end <= start || !text) continue;
    cues.push({ start, end, text });
  }
  return cues.sort((a, b) => a.start - b.start);
}

/** Trechos do filme já traduzidos, em segundos. */
export type Spans = ReadonlyArray<readonly [number, number]>;

export function addSpan(spans: Spans, from: number, to: number): Array<[number, number]> {
  if (!(to > from)) return spans.map(([a, b]) => [a, b]);
  const out: Array<[number, number]> = [];
  for (const [a, b] of [...spans, [from, to] as const].sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && a <= last[1] + 0.001) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/** Fim do trecho pronto que contém `at`; o próprio `at` quando não há nada pronto ali. */
export function coveredUntil(spans: Spans, at: number): number {
  return spans.find(([from, to]) => from <= at + 0.001 && at < to)?.[1] ?? at;
}

/** Um pouco antes da posição: quem volta alguns segundos ainda vê a legenda. */
const BEHIND = 8;
const CHUNK = 60;
/** Trecho pequeno longe da hora espera juntar mais, para render frases inteiras. */
const MIN_CHUNK = 15;
const URGENT = 20;

/**
 * Próximo trecho a traduzir: a partir de onde se está, até onde o player já tem o vídeo.
 * `null` = nada a fazer agora.
 */
export function nextChunk(spans: Spans, position: number, ready: number, duration: number): [number, number] | null {
  const from = coveredUntil(spans, Math.max(0, position - BEHIND));
  let to = Math.min(ready, duration, from + CHUNK);
  const nextDone = spans.find(([start]) => start > from)?.[0];
  if (nextDone !== undefined) to = Math.min(to, nextDone);
  if (!(to - from > 0.05)) return null;
  const closes = to === nextDone || to >= duration - 0.05;
  if (!closes && to - from < MIN_CHUNK && from - position > URGENT) return null;
  return [from, to];
}

/** Primeiro trecho ainda sem tradução, do começo do filme. Para a legenda que já chegou inteira. */
export function firstHole(spans: Spans, duration: number): [number, number] | null {
  const from = coveredUntil(spans, 0);
  if (from >= duration - 0.05) return null;
  const nextDone = spans.find(([start]) => start > from)?.[0] ?? duration;
  return [from, Math.min(from + CHUNK, nextDone, duration)];
}

/** Atualizar a legenda no player relê o arquivo: só quando o trecho lá está acabando. */
export function shouldPublish(published: Spans, translated: Spans, position: number, duration: number): boolean {
  const shown = coveredUntil(published, position);
  const have = coveredUntil(translated, position);
  if (have <= shown + 0.05) return false;
  return shown - position < 40 || have >= duration - 0.05;
}

export function cueVisible(cues: readonly TimedText[], position: number): boolean {
  return cues.some((cue) => cue.start - 0.6 <= position && position <= cue.end + 0.2);
}
