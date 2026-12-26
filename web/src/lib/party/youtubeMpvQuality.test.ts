import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  YOUTUBE_MPV_QUALITY_KEY,
  normalizeYouTubeMpvQuality,
  readYouTubeMpvQuality,
  writeYouTubeMpvQuality,
  youtubeMpvQualityChange,
  youtubeMpvQualityMenu,
  youtubeMpvRequestHeight,
} from './youtubeMpvQuality.ts';

function memory(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    data,
  };
}

test('preferência: só default ou altura válida', () => {
  assert.equal(YOUTUBE_MPV_QUALITY_KEY, 'telinha-youtube-mpv-quality');
  assert.equal(normalizeYouTubeMpvQuality('1080'), '1080');
  assert.equal(normalizeYouTubeMpvQuality('default'), 'default');
  for (const bad of ['', '99', '5000', '720.5', 'abc', '1080p', null, undefined]) {
    assert.equal(normalizeYouTubeMpvQuality(bad), 'default');
  }
  assert.equal(readYouTubeMpvQuality(memory({ [YOUTUBE_MPV_QUALITY_KEY]: '720' })), '720');
  assert.equal(readYouTubeMpvQuality(memory({ [YOUTUBE_MPV_QUALITY_KEY]: 'lixo' })), 'default');
  assert.equal(readYouTubeMpvQuality(memory()), 'default');
});

test('preferência: storage que falha não derruba', () => {
  const broken = { getItem: () => { throw new Error('negado'); }, setItem: () => { throw new Error('cheio'); } };
  assert.equal(readYouTubeMpvQuality(broken), 'default');
  writeYouTubeMpvQuality('1080', broken);
});

test('preferência: grava a chave própria', () => {
  const store = memory();
  writeYouTubeMpvQuality('1080', store);
  assert.equal(store.data.get(YOUTUBE_MPV_QUALITY_KEY), '1080');
  writeYouTubeMpvQuality('nada', store);
  assert.equal(store.data.get(YOUTUBE_MPV_QUALITY_KEY), 'default');
});

test('altura pedida: escolhida ou automático da tela', () => {
  assert.equal(youtubeMpvRequestHeight('720', 1440), 720);
  assert.equal(youtubeMpvRequestHeight('default', 1080), 1080);
  assert.equal(youtubeMpvRequestHeight('default', 1440), 1440);
});

test('menu: alturas em ordem decrescente, automático no fim', () => {
  const menu = youtubeMpvQualityMenu([360, 1080, 144, 720, 1080], 'default', 1080);
  assert.deepEqual(menu.options.map((option) => option.id), ['1080', '720', '360', '144', 'default']);
  assert.deepEqual(menu.options.slice(0, 3).map((option) => option.label), ['1080p', '720p', '360p']);
  assert.deepEqual(menu.options.slice(0, 3).map((option) => option.hd), [true, true, false]);
  assert.equal(menu.options[4].label, 'Automático (1080p)');
  assert.equal(menu.current, 'default');
  assert.equal(menu.hd, true);
});

test('menu: automático sem altura tocando ou fora de automático', () => {
  assert.equal(youtubeMpvQualityMenu([720], 'default', null).options[1].label, 'Automático');
  assert.equal(youtubeMpvQualityMenu([720, 1080], '720', 720).options[2].label, 'Automático');
  assert.equal(youtubeMpvQualityMenu([720], 'default', 480).hd, false);
});

test('menu: live (sem alturas) só mostra o automático', () => {
  const menu = youtubeMpvQualityMenu([], 'default', null);
  assert.deepEqual(menu.options, [{ id: 'default', label: 'Automático' }]);
  assert.equal(menu.current, 'default');
});

test('menu: preferência ausente marca a maior altura que não passa dela', () => {
  assert.equal(youtubeMpvQualityMenu([720, 480], '1080', 720).current, '720');
  assert.equal(youtubeMpvQualityMenu([720, 480], '360', 480).current, 'default');
  assert.equal(youtubeMpvQualityMenu([720, 480, 1080], '1080', 1080).current, '1080');
});

test('escolha: a que já está marcada não faz nada', () => {
  assert.equal(youtubeMpvQualityChange('720', '720', 720, 1080), null);
  assert.equal(youtubeMpvQualityChange('default', 'default', 1080, 1080), null);
});

test('escolha: reabre só quando a altura pedida muda', () => {
  assert.deepEqual(youtubeMpvQualityChange('default', '1080', 1080, 1080), { choice: '1080', reopen: false });
  assert.deepEqual(youtubeMpvQualityChange('1080', '720', 1080, 1080), { choice: '720', reopen: true });
  assert.deepEqual(youtubeMpvQualityChange('720', 'default', 720, 1440), { choice: 'default', reopen: true });
});
