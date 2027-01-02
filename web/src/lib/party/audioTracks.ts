import { subtitleLanguageKey, subtitleLanguageName } from './subtitleLabels.ts';

export interface FileAudioTrack {
  lang: string;
  name: string;
  codec: string;
  channels: number;
  isDefault: boolean;
  enabledAt: number | null;
  defaultAt: number | null;
  /** O arquivo marca a faixa como do idioma original (FlagOriginal). */
  original?: boolean;
}

export interface AudioScan {
  done: boolean;
  tracks: FileAudioTrack[];
}

export interface AudioFlag {
  offset: number;
  value: 0 | 1;
}

const ID_SEGMENT = 0x18538067;
const ID_TRACKS = 0x1654AE6B;
const ID_CLUSTER = 0x1F43B675;
const ID_CUES = 0x1C53BB6B;
const ID_TRACK = 0xae;
const ID_TYPE = 0x83;
const ID_ENABLED = 0xb9;
const ID_DEFAULT = 0x88;
const ID_LANG = 0x22b59c;
const ID_LANG_IETF = 0x22b59d;
const ID_CODEC = 0x86;
const ID_NAME = 0x536e;
const ID_AUDIO = 0xe1;
const ID_CHANNELS = 0x9f;

function readVint(data: Uint8Array, pos: number, keepMarker: boolean): { value: number; next: number } | null {
  if (pos >= data.length || data[pos] === 0) return null;
  let width = 1;
  let mask = 0x80;
  while (width <= 8 && (data[pos]! & mask) === 0) {
    width += 1;
    mask >>= 1;
  }
  if (width > 8 || pos + width > data.length) return null;
  // O marcador sai antes da soma: num tamanho de 8 bytes ele passa de 2^53 e arredonda o resto.
  let value = keepMarker ? data[pos]! : data[pos]! & (mask - 1);
  for (let index = 1; index < width; index += 1) value = value * 256 + data[pos + index]!;
  return { value, next: pos + width };
}

function textAt(data: Uint8Array, start: number, end: number): string {
  return new TextDecoder().decode(data.subarray(start, end)).replace(/\0/g, '').trim();
}

function uintAt(data: Uint8Array, start: number, end: number): number {
  let value = 0;
  for (let index = start; index < end && index < start + 6; index += 1) value = value * 256 + data[index]!;
  return value;
}

function codecName(raw: string): string {
  const code = raw.trim();
  const lower = code.toLowerCase();
  if (lower.startsWith('a_aac') || lower === 'mp4a') return 'AAC';
  if (lower === 'a_ac3' || lower === 'ac-3' || lower === 'sac3') return 'AC3';
  if (lower === 'a_eac3' || lower === 'ec-3') return 'E-AC3';
  if (lower.startsWith('a_dts') || lower.startsWith('dts')) return 'DTS';
  if (lower === 'a_opus' || lower === 'opus') return 'Opus';
  if (lower === 'a_vorbis') return 'Vorbis';
  if (lower === 'a_flac' || lower === 'flac') return 'FLAC';
  if (lower === 'a_truehd') return 'TrueHD';
  if (lower.startsWith('a_mpeg/l3') || lower === '.mp3') return 'MP3';
  if (lower.startsWith('a_pcm') || lower === 'twos' || lower === 'sowt') return 'PCM';
  if (lower === 'alac') return 'ALAC';
  return code ? code.slice(0, 12) : '';
}

function parseTrack(data: Uint8Array, start: number, end: number): FileAudioTrack | null {
  let type = 0;
  let lang = '';
  let ietf = '';
  let name = '';
  let codec = '';
  let channels = 0;
  let sawDefault = false;
  let isDefault = true;
  let enabledAt: number | null = null;
  let defaultAt: number | null = null;
  let pos = start;
  while (pos + 2 <= end) {
    const id = readVint(data, pos, true);
    const size = id && readVint(data, id.next, false);
    if (!id || !size || size.next + size.value > end) break;
    const body = size.next;
    const bodyEnd = body + size.value;
    if (id.value === ID_TYPE) type = uintAt(data, body, bodyEnd);
    else if (id.value === ID_ENABLED && size.value === 1) enabledAt = body;
    else if (id.value === ID_DEFAULT && size.value === 1) {
      sawDefault = true;
      isDefault = data[body] !== 0;
      defaultAt = body;
    } else if (id.value === ID_LANG) lang = textAt(data, body, bodyEnd);
    else if (id.value === ID_LANG_IETF) ietf = textAt(data, body, bodyEnd);
    else if (id.value === ID_CODEC) codec = textAt(data, body, bodyEnd);
    else if (id.value === ID_NAME) name = textAt(data, body, bodyEnd);
    else if (id.value === ID_AUDIO) {
      let audioPos = body;
      while (audioPos + 2 <= bodyEnd) {
        const audioId = readVint(data, audioPos, true);
        const audioSize = audioId && readVint(data, audioId.next, false);
        if (!audioId || !audioSize || audioSize.next + audioSize.value > bodyEnd) break;
        if (audioId.value === ID_CHANNELS) channels = uintAt(data, audioSize.next, audioSize.next + audioSize.value);
        audioPos = audioSize.next + audioSize.value;
      }
    }
    pos = bodyEnd;
  }
  if (type !== 2) return null;
  return {
    lang: (ietf || lang || 'und').toLowerCase(),
    name,
    codec: codecName(codec),
    channels,
    isDefault: sawDefault ? isDefault : true,
    enabledAt,
    defaultAt,
  };
}

function parseEbml(data: Uint8Array): AudioScan {
  const tracks: FileAudioTrack[] = [];
  let pos = 0;
  let sawSegment = false;
  while (pos + 2 <= data.length) {
    const id = readVint(data, pos, true);
    const size = id && readVint(data, id.next, false);
    if (!id || !size) return { done: false, tracks };
    const unknown = size.value === 2 ** (7 * (size.next - id.next)) - 1;
    const body = size.next;
    // O Segment ocupa o arquivo inteiro: num trecho do começo ele sempre "passa" do fim
    // dos dados. Entra nele mesmo assim (as faixas ficam no início).
    if (id.value === ID_SEGMENT && !unknown && body + size.value > data.length) {
      const inner = parseSegment(data, body, data.length, true);
      return { done: inner.done, tracks: [...tracks, ...inner.tracks] };
    }
    if (!unknown && body + size.value > data.length) {
      if (id.value === ID_TRACKS) return { done: false, tracks: [...tracks, ...parseTrackList(data, body, data.length, false)] };
      return { done: sawSegment && id.value === ID_CLUSTER, tracks };
    }
    const bodyEnd = unknown ? data.length : body + size.value;
    if (id.value === ID_SEGMENT) {
      sawSegment = true;
      const inner = parseSegment(data, body, bodyEnd, unknown);
      tracks.push(...inner.tracks);
      return { done: inner.done, tracks };
    }
    if (id.value === ID_CLUSTER) return { done: true, tracks };
    if (unknown) return { done: false, tracks };
    pos = bodyEnd;
  }
  return { done: data.length > 32, tracks };
}

function parseSegment(data: Uint8Array, start: number, end: number, open: boolean): AudioScan {
  const tracks: FileAudioTrack[] = [];
  let pos = start;
  while (pos + 2 <= end) {
    const id = readVint(data, pos, true);
    const size = id && readVint(data, id.next, false);
    if (!id || !size) return { done: !open && pos >= end, tracks };
    const body = size.next;
    if (body + size.value > end) {
      if (id.value === ID_TRACKS) return { done: false, tracks: [...tracks, ...parseTrackList(data, body, end, false)] };
      return { done: id.value === ID_CLUSTER || id.value === ID_CUES, tracks };
    }
    const bodyEnd = body + size.value;
    if (id.value === ID_TRACKS) tracks.push(...parseTrackList(data, body, bodyEnd, true));
    if (id.value === ID_CLUSTER || id.value === ID_CUES) return { done: true, tracks };
    pos = bodyEnd;
  }
  return { done: !open, tracks };
}

function parseTrackList(data: Uint8Array, start: number, end: number, complete: boolean): FileAudioTrack[] {
  const tracks: FileAudioTrack[] = [];
  let pos = start;
  while (pos + 2 <= end) {
    const id = readVint(data, pos, true);
    const size = id && readVint(data, id.next, false);
    if (!id || !size || size.next + size.value > end) break;
    if (id.value === ID_TRACK) {
      const track = parseTrack(data, size.next, size.next + size.value);
      if (track) tracks.push(track);
    }
    pos = size.next + size.value;
  }
  if (!complete && pos < end) return tracks;
  return tracks;
}

function isEbml(data: Uint8Array): boolean {
  return data.length >= 4 && (
    (data[0] === 0x1a && data[1] === 0x45 && data[2] === 0xdf && data[3] === 0xa3)
    || (data[0] === 0x18 && data[1] === 0x53 && data[2] === 0x80 && data[3] === 0x67)
  );
}

function isMp4(data: Uint8Array): boolean {
  if (data.length < 8) return false;
  const type = String.fromCharCode(data[4]!, data[5]!, data[6]!, data[7]!);
  return type === 'ftyp' || type === 'moov' || type === 'mdat' || type === 'free' || type === 'wide' || type === 'skip';
}

interface BoxList {
  boxes: Array<{ type: string; body: number; end: number }>;
  incomplete: boolean;
}

function boxes(data: Uint8Array, start: number, end: number): BoxList {
  const found: BoxList['boxes'] = [];
  let pos = start;
  while (pos + 8 <= end) {
    const size32 = data[pos]! * 0x1000000 + (data[pos + 1]! << 16) + (data[pos + 2]! << 8) + data[pos + 3]!;
    const type = String.fromCharCode(data[pos + 4]!, data[pos + 5]!, data[pos + 6]!, data[pos + 7]!);
    let header = 8;
    let size = size32;
    if (size32 === 1) {
      if (pos + 16 > end) return { boxes: found, incomplete: true };
      const high = data[pos + 8]! * 0x1000000 + (data[pos + 9]! << 16) + (data[pos + 10]! << 8) + data[pos + 11]!;
      if (high !== 0) return { boxes: found, incomplete: false };
      size = data[pos + 12]! * 0x1000000 + (data[pos + 13]! << 16) + (data[pos + 14]! << 8) + data[pos + 15]!;
      header = 16;
    }
    if (size < header) return { boxes: found, incomplete: false };
    if (pos + size > end) {
      if (type === 'mdat') return { boxes: found, incomplete: false };
      return { boxes: found, incomplete: true };
    }
    found.push({ type, body: pos + header, end: pos + size });
    pos += size;
  }
  return { boxes: found, incomplete: false };
}

function languageCode(data: Uint8Array, offset: number): string {
  if (offset + 2 > data.length) return '';
  const packed = (data[offset]! << 8) | data[offset + 1]!;
  const chars = [String.fromCharCode(((packed >> 10) & 31) + 0x60), String.fromCharCode(((packed >> 5) & 31) + 0x60), String.fromCharCode((packed & 31) + 0x60)];
  const code = chars.join('');
  return /^[a-z]{3}$/.test(code) && code !== 'und' ? code : '';
}

function parseMdhd(data: Uint8Array, start: number, end: number): string {
  if (start >= end) return '';
  const version = data[start] ?? 0;
  const offset = start + (version === 1 ? 32 : 20);
  return languageCode(data, offset);
}

function parseStsd(data: Uint8Array, start: number, end: number): { codec: string; channels: number } {
  if (start + 8 > end) return { codec: '', channels: 0 };
  const entries = boxes(data, start + 8, end);
  const entry = entries.boxes[0];
  if (!entry || entry.body + 18 > entry.end) return { codec: '', channels: 0 };
  const channels = (data[entry.body + 16]! << 8) | data[entry.body + 17]!;
  return { codec: codecName(entry.type), channels };
}

function parseTrak(data: Uint8Array, start: number, end: number): FileAudioTrack | null {
  let lang = '';
  let codec = '';
  let channels = 0;
  let audio = false;
  for (const child of boxes(data, start, end).boxes) {
    if (child.type !== 'mdia') continue;
    for (const media of boxes(data, child.body, child.end).boxes) {
      if (media.type === 'mdhd') lang = parseMdhd(data, media.body, media.end);
      if (media.type === 'hdlr' && media.body + 12 <= media.end) {
        audio = String.fromCharCode(data[media.body + 8]!, data[media.body + 9]!, data[media.body + 10]!, data[media.body + 11]!) === 'soun';
      }
      if (media.type === 'minf') {
        for (const minf of boxes(data, media.body, media.end).boxes) {
          if (minf.type !== 'stbl') continue;
          for (const table of boxes(data, minf.body, minf.end).boxes) {
            if (table.type === 'stsd') {
              const sample = parseStsd(data, table.body, table.end);
              codec = sample.codec;
              channels = sample.channels;
            }
          }
        }
      }
    }
  }
  if (!audio) return null;
  return { lang: lang || 'und', name: '', codec, channels, isDefault: true, enabledAt: null, defaultAt: null };
}

function parseMp4(data: Uint8Array): AudioScan {
  const top = boxes(data, 0, data.length);
  const tracks: FileAudioTrack[] = [];
  let sawMoov = false;
  for (const box of top.boxes) {
    if (box.type !== 'moov') continue;
    sawMoov = true;
    for (const child of boxes(data, box.body, box.end).boxes) {
      if (child.type !== 'trak') continue;
      const track = parseTrak(data, child.body, child.end);
      if (track) tracks.push(track);
    }
  }
  if (tracks.length) tracks[0]!.isDefault = true;
  return { done: !top.incomplete || sawMoov, tracks };
}

async function readRange(url: string, length: number): Promise<Uint8Array | null> {
  try {
    const response = await fetch(url, {
      headers: { Range: `bytes=0-${length - 1}` },
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok && response.status !== 206) return null;
    const reader = response.body?.getReader();
    if (!reader) return new Uint8Array(await response.arrayBuffer());
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (total < length) {
      const step = await reader.read();
      if (step.done || !step.value) break;
      chunks.push(step.value);
      total += step.value.length;
    }
    await reader.cancel().catch(() => undefined);
    const bytes = new Uint8Array(Math.min(total, length));
    let offset = 0;
    for (const chunk of chunks) {
      const take = Math.min(chunk.length, bytes.length - offset);
      bytes.set(chunk.subarray(0, take), offset);
      offset += take;
      if (offset >= bytes.length) break;
    }
    return bytes;
  } catch {
    return null;
  }
}

/** Lê o começo do arquivo que o player já está tocando. */
export async function loadFileAudioTracks(url: string): Promise<FileAudioTrack[]> {
  const first = await readRange(url, 1024 * 1024);
  if (!first) return [];
  const scan = scanAudioTracks(first);
  if (scan.done) return scan.tracks;
  const more = await readRange(url, 4 * 1024 * 1024);
  return more ? scanAudioTracks(more).tracks : scan.tracks;
}

/** Lê faixas de áudio no começo de um MKV, WebM ou MP4. */
export function scanAudioTracks(data: Uint8Array): AudioScan {
  if (isMp4(data)) return parseMp4(data);
  if (isEbml(data)) return parseEbml(data);
  if (data.length < 16) return { done: false, tracks: [] };
  return { done: true, tracks: [] };
}

/** Bytes de FlagEnabled/FlagDefault para deixar só a faixa escolhida. */
export function audioSwitchFlags(tracks: FileAudioTrack[], index: number): AudioFlag[] | null {
  if (tracks.length < 2 || index < 0 || index >= tracks.length) return null;
  if (tracks.some((track) => track.enabledAt === null && track.defaultAt === null)) return null;
  const flags: AudioFlag[] = [];
  tracks.forEach((track, trackIndex) => {
    const value: 0 | 1 = trackIndex === index ? 1 : 0;
    if (track.enabledAt !== null) flags.push({ offset: track.enabledAt, value });
    if (track.defaultAt !== null) flags.push({ offset: track.defaultAt, value });
  });
  return flags;
}

export function audioChannelLayout(channels: number): string {
  if (channels === 1) return '1.0';
  if (channels === 2) return '2.0';
  if (channels === 3) return '2.1';
  if (channels === 6) return '5.1';
  if (channels === 8) return '7.1';
  if (channels > 0) return `${channels}ch`;
  return '';
}

export function audioTrackLines(track: Pick<FileAudioTrack, 'lang' | 'name' | 'codec' | 'channels'>): { title: string; detail: string } {
  const code = track.lang && track.lang !== 'und' ? track.lang.toLowerCase() : '';
  const bits = [audioChannelLayout(track.channels), track.codec].filter(Boolean).join(', ');
  const titled = track.name.trim();
  const title = code && bits ? `${code} (${bits})` : code || titled || 'Áudio';
  const language = subtitleLanguageName(track.lang || 'und');
  const detail = titled && titled.toLowerCase() !== title.toLowerCase() && titled.toLowerCase() !== code
    ? titled
    : (language !== 'Legenda' && language.toLowerCase() !== title.toLowerCase() ? language : '');
  return { title, detail };
}

const DUBBED = /\b(dub(bed|bing)?|dublad[oa]|dublagem|[mda]vo|voice[- ]?over)\b|дуб|озвуч|перевод/i;
const NOT_THE_FILM = /comment|coment[aá]rio|descri(ption|ptive|tive|ção)|тифло|коммент|isolated|music only/i;
const ORIGINAL = /\boriginal\b|оригинал/i;
const ASIAN = new Set(['ja', 'ko', 'zh']);
const AUDIO_ALIASES: Record<string, string> = { cn: 'zh', cmn: 'zh', yue: 'zh', nb: 'no', nob: 'no', pob: 'pt' };

/** Idioma do áudio sem região: `pt-BR`, `por` e `pob` são `pt`. */
function audioLanguageKey(lang: string): string {
  const key = subtitleLanguageKey(lang.split(/[-_]/)[0] ?? '');
  return AUDIO_ALIASES[key] ?? key;
}

/**
 * A faixa com o áudio original do filme, ou -1 para deixar a que o arquivo escolheu.
 * A ordem do arquivo não serve: um remux russo traz 38 dublagens antes do inglês.
 * Vale, nesta ordem: o idioma da ficha, a marca de "original" do arquivo e, sem nenhum dos
 * dois, japonês/coreano/chinês junto de uma dublagem, ou inglês. No idioma, a de mais canais.
 */
export function originalAudioIndex(
  tracks: ReadonlyArray<Pick<FileAudioTrack, 'lang' | 'name' | 'channels' | 'original'>>,
  originalLang?: string,
): number {
  if (tracks.length < 2) return -1;
  const all = tracks.map((track, index) => ({ index, name: track.name, channels: track.channels, original: track.original === true, lang: audioLanguageKey(track.lang) }));
  const film = all.filter((track) => !NOT_THE_FILM.test(track.name));
  const spoken = film.filter((track) => !DUBBED.test(track.name));
  const best = (list: typeof all) => list.reduce((top, track) => (track.channels > top.channels ? track : top)).index;

  const wanted = originalLang ? audioLanguageKey(originalLang) : '';
  if (wanted) {
    const same = spoken.filter((track) => track.lang === wanted);
    if (same.length) return best(same);
    const dubbed = film.filter((track) => track.lang === wanted);
    if (dubbed.length) return best(dubbed);
  }
  const marked = spoken.filter((track) => track.original);
  if (marked.length) return best(marked);
  const named = spoken.filter((track) => ORIGINAL.test(track.name));
  if (named.length) return best(named);
  // A ficha diz o idioma e o arquivo não tem: não adivinha outro.
  if (wanted) return -1;
  const languages = new Set(spoken.map((track) => track.lang));
  const asian = spoken.filter((track) => ASIAN.has(track.lang));
  // Com muitos idiomas, japonês é só mais uma dublagem de um filme em inglês.
  if (asian.length && languages.size <= 3) return best(asian);
  const english = spoken.filter((track) => track.lang === 'en');
  return english.length ? best(english) : -1;
}
