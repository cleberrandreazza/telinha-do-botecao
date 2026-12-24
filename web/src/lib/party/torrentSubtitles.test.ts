import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isTorrentSubtitle, torrentSubtitles } from './torrentSubtitles.ts';

const pack = (...paths: string[]) => paths.map((path, index) => ({ index, path, size: 1000 - index }));
const found = (fileIdx: number, files: ReturnType<typeof pack>) => torrentSubtitles({ fileIdx, files }).map((item) => [item.lang, item.url]);

test('filme com pasta Subs: ingles comum antes do SDH, sem idioma no nome, outras linguas por ultimo, so de regua', () => {
  const files = pack(
    'Club.Kid.2026.1080p.WEBRip.x264.AAC5.1-[YTS].mp4',
    'Club.Kid.2026.1080p.WEBRip.x264.AAC5.1-[YTS].srt',
    'Subs/AUTO.fre.srt',
    'Subs/English [SDH].eng.srt',
    'Subs/English.eng.srt',
    'Subs/Français (Canada).fre.srt',
  );
  assert.deepEqual(found(0, files), [['und', 'telinha-torrent:1'], ['en', 'telinha-torrent:4'], ['en', 'telinha-torrent:3'], ['other', 'telinha-torrent:2'], ['other', 'telinha-torrent:5']]);
  assert.ok(isTorrentSubtitle('telinha-torrent:4'));
  assert.ok(!isTorrentSubtitle('https://exemplo.com/a.srt'));
});

test('pt-BR pelo nome; portugues sem dizer de onde so de regua e legenda so de placas fora', () => {
  const files = pack('Filme.mkv', 'Subs/Brazilian.por.srt', 'Subs/Portuguese.por.srt', 'Filme.pt-BR.srt', 'Filme.pt-BR.forced.srt', 'Subs/2_English.srt');
  assert.deepEqual(found(0, files), [['pob', 'telinha-torrent:1'], ['pob', 'telinha-torrent:3'], ['en', 'telinha-torrent:5'], ['other', 'telinha-torrent:2']]);
});

test('titulo com nome de lingua nao conta como idioma', () => {
  assert.deepEqual(found(0, pack('The.English.Patient.mkv', 'The.English.Patient.fre.srt')), [['other', 'telinha-torrent:1']]);
});

test('temporada: so a legenda do episodio, no nome ou na pasta', () => {
  const files = pack('S/Show.S01E01.mkv', 'S/Show.S01E10.mkv', 'S/Show.S01E01.en.srt', 'S/Show.S01E10.en.srt', 'Subs/Show.S01E01/2_English.srt', 'Subs/English.srt');
  assert.deepEqual(found(0, files), [['en', 'telinha-torrent:2'], ['en', 'telinha-torrent:4']]);
  assert.deepEqual(found(1, files), [['en', 'telinha-torrent:3']]);
});

test('amostra nao conta como outro video', () => {
  assert.deepEqual(found(0, pack('Filme.mkv', 'Sample/sample.mkv', 'English.srt')), [['en', 'telinha-torrent:2']]);
});
