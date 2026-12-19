import assert from 'node:assert/strict';
import { test } from 'node:test';
import { audioSwitchFlags, audioTrackLines, scanAudioTracks } from './audioTracks.ts';

function vint(value: number): number[] {
  if (value < 0x7f) return [0x80 | value];
  if (value < 0x3fff) return [0x40 | ((value >> 8) & 0xff), value & 0xff];
  throw new Error(`tamanho grande demais: ${value}`);
}

function element(id: number[], data: number[]): number[] {
  return [...id, ...vint(data.length), ...data];
}

function uint(id: number[], value: number): number[] {
  const raw: number[] = [];
  let rest = value;
  do {
    raw.push(rest & 0xff);
    rest = Math.floor(rest / 256);
  } while (rest > 0);
  return element(id, raw.reverse());
}

function text(id: number[], value: string): number[] {
  return element(id, [...new TextEncoder().encode(value)]);
}

function box(type: string, payload: number[]): number[] {
  const size = 8 + payload.length;
  return [(size >> 24) & 0xff, (size >> 16) & 0xff, (size >> 8) & 0xff, size & 0xff, ...type.split('').map((char) => char.charCodeAt(0)), ...payload];
}

test('mkv lista idioma, canais e codec, e marca a faixa padrão', () => {
  const eng = element([0xae], [
    ...uint([0xd7], 1),
    ...uint([0x83], 2),
    ...uint([0xb9], 1),
    ...uint([0x88], 1),
    ...text([0x22, 0xb5, 0x9c], 'eng'),
    ...text([0x86], 'A_AAC'),
    ...text([0x53, 0x6e], 'English'),
    ...element([0xe1], uint([0x9f], 6)),
  ]);
  const por = element([0xae], [
    ...uint([0xd7], 2),
    ...uint([0x83], 2),
    ...uint([0xb9], 1),
    ...uint([0x88], 0),
    ...text([0x22, 0xb5, 0x9c], 'por'),
    ...text([0x86], 'A_AC3'),
    ...element([0xe1], uint([0x9f], 2)),
  ]);
  const tracks = element([0x16, 0x54, 0xae, 0x6b], [...eng, ...por]);
  const cluster = element([0x1f, 0x43, 0xb6, 0x75], [0]);
  const segment = element([0x18, 0x53, 0x80, 0x67], [...tracks, ...cluster]);
  const scan = scanAudioTracks(Uint8Array.from(segment));
  assert.equal(scan.done, true);
  assert.equal(scan.tracks.length, 2);
  assert.equal(scan.tracks[0]?.lang, 'eng');
  assert.equal(scan.tracks[0]?.codec, 'AAC');
  assert.equal(scan.tracks[0]?.channels, 6);
  assert.equal(scan.tracks[0]?.isDefault, true);
  assert.equal(scan.tracks[0]?.name, 'English');
  assert.equal(scan.tracks[1]?.lang, 'por');
  assert.equal(scan.tracks[1]?.codec, 'AC3');
  assert.equal(scan.tracks[1]?.channels, 2);
  assert.equal(scan.tracks[1]?.isDefault, false);
  assert.deepEqual(audioTrackLines(scan.tracks[0]!), { title: 'eng (5.1, AAC)', detail: 'English' });
  assert.deepEqual(audioTrackLines(scan.tracks[1]!), { title: 'por (2.0, AC3)', detail: 'Português (Portugal)' });
  const flags = audioSwitchFlags(scan.tracks, 1);
  assert.ok(flags);
  const bytes = Uint8Array.from(segment);
  for (const flag of flags!) bytes[flag.offset] = flag.value;
  const again = scanAudioTracks(bytes);
  assert.equal(again.tracks[0]?.isDefault, false);
  assert.equal(again.tracks[1]?.isDefault, true);
});

test('mp4 lista a faixa de áudio do moov', () => {
  const mdhd = Array.from({ length: 24 }, () => 0);
  const packed = ((5 << 10) | (14 << 5) | 7);
  mdhd[20] = (packed >> 8) & 0xff;
  mdhd[21] = packed & 0xff;
  const hdlr = Array.from({ length: 24 }, () => 0);
  'soun'.split('').forEach((char, index) => { hdlr[8 + index] = char.charCodeAt(0); });
  const entry = Array.from({ length: 20 }, () => 0);
  entry[17] = 2;
  const stsd = [0, 0, 0, 0, 0, 0, 0, 1, ...box('mp4a', entry)];
  const trak = box('trak', box('mdia', [
    ...box('mdhd', mdhd),
    ...box('hdlr', hdlr),
    ...box('minf', box('stbl', box('stsd', stsd))),
  ]));
  const file = [...box('ftyp', [...'isom'.split('').map((char) => char.charCodeAt(0)), 0, 0, 0, 0]), ...box('moov', trak)];
  const scan = scanAudioTracks(Uint8Array.from(file));
  assert.equal(scan.done, true);
  assert.equal(scan.tracks.length, 1);
  assert.equal(scan.tracks[0]?.lang, 'eng');
  assert.equal(scan.tracks[0]?.codec, 'AAC');
  assert.equal(scan.tracks[0]?.channels, 2);
  assert.equal(audioTrackLines(scan.tracks[0]!).title, 'eng (2.0, AAC)');
  assert.equal(audioSwitchFlags(scan.tracks, 0), null);
});

test('mkv real: Segment declara o arquivo inteiro e so o comeco foi lido', () => {
  const audio = (lang: string, flagDefault: number | null) => element([0xae], [
    ...uint([0xd7], lang === 'eng' ? 2 : 3),
    ...uint([0x83], 2),
    ...(flagDefault === null ? [] : uint([0x88], flagDefault)),
    ...text([0x22, 0xb5, 0x9c], lang),
    ...text([0x86], 'A_AAC'),
  ]);
  const video = element([0xae], [...uint([0xd7], 1), ...uint([0x83], 1), ...text([0x86], 'V_MPEG4/ISO/AVC')]);
  const ebmlHeader = element([0x1a, 0x45, 0xdf, 0xa3], uint([0x42, 0x82], 1));
  const info = element([0x15, 0x49, 0xa9, 0x66], uint([0x2a, 0xd7, 0xb1], 1_000_000));
  const tracks = element([0x16, 0x54, 0xae, 0x6b], [...video, ...audio('eng', null), ...audio('por', 0)]);
  // Cluster cortado no meio, como num trecho de 1 MB de um filme de vários GB.
  const clusterStart = [0x1f, 0x43, 0xb6, 0x75, 0x01, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x00, 0xe7, 0x81, 0x00];
  const body = [...info, ...tracks, ...clusterStart];
  // Tamanho de 8 bytes do Segment: 6,9 GB, muito além dos dados.
  const segment = [0x18, 0x53, 0x80, 0x67, 0x01, 0x00, 0x00, 0x01, 0x9c, 0x00, 0x00, 0x00, ...body];
  const scan = scanAudioTracks(Uint8Array.from([...ebmlHeader, ...segment]));
  assert.equal(scan.done, true);
  assert.deepEqual(scan.tracks.map((track) => [track.lang, track.isDefault]), [['eng', true], ['por', false]]);
});
