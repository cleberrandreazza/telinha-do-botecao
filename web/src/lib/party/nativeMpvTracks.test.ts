import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nativeAudioMenu, nativeSubtitleMenu, sameNativeStatus, sameNativeTracks, type NativeMpvTrack } from './nativeMpvTracks.ts';

function track(partial: Partial<NativeMpvTrack> & Pick<NativeMpvTrack, 'id' | 'kind'>): NativeMpvTrack {
  return { lang: null, title: null, codec: null, channels: null, selected: false, external: false, externalFilename: null, ...partial };
}

test('menu de audio lista as faixas do mpv e marca a que toca', () => {
  const menu = nativeAudioMenu([
    track({ id: 1, kind: 'video' }),
    track({ id: 1, kind: 'audio', lang: 'jpn', codec: 'opus', channels: 8 }),
    track({ id: 2, kind: 'audio', lang: 'eng', title: 'Dublado', codec: 'aac', channels: 2, selected: true }),
  ]);
  assert.deepEqual(menu.ids, [1, 2]);
  assert.equal(menu.selected, 1);
  assert.equal(menu.tracks[0]?.codec, 'OPUS');
  assert.equal(menu.tracks[1]?.name, 'Dublado');
});

test('menu de legenda junta embutidas e externas e reconhece a externa ja carregada', () => {
  const external = [
    { lang: 'pob', label: 'pt-BR', url: 'https://subs.example/a.srt' },
    { lang: 'eng', label: 'en', url: 'https://subs.example/b.srt' },
  ];
  const tracks = [
    track({ id: 1, kind: 'sub', lang: 'eng', codec: 'hdmv_pgs_subtitle' }),
    track({ id: 2, kind: 'sub', external: true, externalFilename: 'https://subs.example/a.srt', selected: true }),
  ];
  const menu = nativeSubtitleMenu(tracks, external);
  const embedded = menu.options.find((option) => option.url === 'mpv-sid:1');
  const loaded = menu.options.find((option) => option.url === 'https://subs.example/a.srt');
  const pending = menu.options.find((option) => option.url === 'https://subs.example/b.srt');
  assert.equal(embedded?.sid, 1);
  assert.equal(embedded?.embedded, 'Faixa 1 · PGS');
  assert.equal(loaded?.embedded, undefined);
  assert.equal(loaded?.sid, 2);
  assert.equal(pending?.sid, null);
  assert.equal(menu.options[menu.selected]?.url, 'https://subs.example/a.srt');
});

test('sem legenda ativa o menu fica em desativadas', () => {
  const menu = nativeSubtitleMenu([track({ id: 3, kind: 'sub', lang: 'por' })], []);
  assert.equal(menu.selected, -1);
  assert.equal(menu.options.length, 1);
});

test('estado do mpv igual para a tela ignora variacao menor que 0,25 s', () => {
  const base = { paused: false, time_pos: 10.01, duration: 100, eof_reached: false, buffering: false };
  assert.equal(sameNativeStatus(base, { ...base, time_pos: 10.06 }), true);
  assert.equal(sameNativeStatus(base, { ...base, time_pos: 10.4 }), false);
  assert.equal(sameNativeStatus(base, { ...base, buffering: true }), false);
  assert.equal(sameNativeStatus({ ...base, cache_end: 40 }, { ...base, cache_end: 40.3 }), true);
  assert.equal(sameNativeStatus({ ...base, cache_end: 40 }, { ...base, cache_end: 42 }), false);
  assert.equal(sameNativeStatus(base, { ...base, cache_end: 42 }), false);
  assert.equal(sameNativeStatus(null, base), false);
  assert.equal(sameNativeStatus(null, null), true);
});

test('lista de faixas igual so quando nada mudou', () => {
  const a = [track({ id: 1, kind: 'audio', selected: true }), track({ id: 2, kind: 'sub' })];
  assert.equal(sameNativeTracks(a, a.map((item) => ({ ...item }))), true);
  assert.equal(sameNativeTracks(a, [a[0]!, { ...a[1]!, selected: true }]), false);
  assert.equal(sameNativeTracks(a, [a[0]!]), false);
});

test('legenda entregue pela copia local continua reconhecida pela url do addon', () => {
  const addon = 'https://subs.example/abc.srt';
  const local = 'http://127.0.0.1:5000/t/token/0.vtt';
  const tracks = [track({ id: 7, kind: 'sub', external: true, externalFilename: local, selected: true })];
  const menu = nativeSubtitleMenu(tracks, [{ lang: 'pob', label: 'Português', url: addon }], new Map([[local, addon]]));
  const option = menu.options[menu.selected];
  assert.equal(option?.url, addon);
  assert.equal(option?.sid, 7);
});
