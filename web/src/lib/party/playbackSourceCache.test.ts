import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PartyPlugin, PluginItem, PluginSource } from './plugins.ts';
import type { PlaybackSourceDiscovery } from './sourceDiscovery.ts';
import {
  dropPlaybackSources,
  loadPlaybackSources,
  peekPlaybackSources,
  playbackSourceKey,
  playbackSourceWithSubtitles,
  resetPlaybackSourceCache,
  watchPlaybackSources,
} from './playbackSourceCache.ts';

const item: PluginItem = { id: 'local-1', title: 'Example', stremio: { type: 'movie', id: 'tt1' } };
const plugin = {
  id: 'addon-1',
  name: 'Addon',
  description: '',
  async search() { return []; },
  async sources() { return []; },
} satisfies PartyPlugin;

const found: PlaybackSourceDiscovery = { sources: [], errors: [] };

test('reaproveita a busca em andamento e o resultado pronto', async () => {
  resetPlaybackSourceCache();
  let calls = 0;
  const discover = async () => {
    calls += 1;
    await new Promise((resolve) => setTimeout(resolve, 10));
    return found;
  };
  const key = playbackSourceKey(plugin.id, item);
  const [first, second] = await Promise.all([
    loadPlaybackSources(plugin, item, discover),
    loadPlaybackSources(plugin, item, discover),
  ]);
  assert.equal(first, found);
  assert.equal(second, found);
  assert.equal(calls, 1);
  assert.equal(peekPlaybackSources(key), found);
  await loadPlaybackSources(plugin, item, discover);
  assert.equal(calls, 1);
});

test('a lista de torrents chega antes das legendas', async () => {
  resetPlaybackSourceCache();
  const partial: PlaybackSourceDiscovery = { sources: [], errors: [] };
  const full: PlaybackSourceDiscovery = { sources: [], errors: [{ provider: 'OpenSubtitles', message: 'ok', count: 1 }] };
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const seen: PlaybackSourceDiscovery[] = [];
  watchPlaybackSources(
    plugin,
    item,
    (update) => {
      if ('discovery' in update) seen.push(update.discovery);
    },
    async () => partial,
    async () => {
      await gate;
      return full;
    },
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(seen[0], partial);
  assert.equal(peekPlaybackSources(playbackSourceKey(plugin.id, item)), null);
  release();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(seen[1], full);
  assert.equal(peekPlaybackSources(playbackSourceKey(plugin.id, item)), full);
});

test('descartar a chave busca de novo', async () => {
  resetPlaybackSourceCache();
  let calls = 0;
  const discover = async () => {
    calls += 1;
    return found;
  };
  await loadPlaybackSources(plugin, item, discover);
  dropPlaybackSources(playbackSourceKey(plugin.id, item));
  await loadPlaybackSources(plugin, item, discover);
  assert.equal(calls, 2);
});

test('fonte escolhida antes das legendas espera a lista com legendas', async () => {
  resetPlaybackSourceCache();
  const source: PluginSource = { label: 'Fonte', url: '', type: 'mp4', infoHash: 'a'.repeat(40), fileIdx: 1 };
  const partial: PlaybackSourceDiscovery = { sources: [{ source, providers: ['p'] }], errors: [] };
  const subtitles = [{ url: 'https://example.com/pt.srt', lang: 'por', label: 'por' }];
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const stop = watchPlaybackSources(plugin, item, () => undefined, async () => partial, async (): Promise<PlaybackSourceDiscovery> => {
    await gate;
    return { sources: [{ source: { ...source, subtitles }, providers: ['p'] }], errors: [] };
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  const key = playbackSourceKey(plugin.id, item);
  const waiting = playbackSourceWithSubtitles(key, source);
  release();
  const result = await waiting;
  assert.deepEqual(result.subtitles, subtitles);
  stop();
});

test('sem busca em andamento devolve a fonte como veio', async () => {
  resetPlaybackSourceCache();
  const source: PluginSource = { label: 'Fonte', url: 'https://example.com/v.mp4', type: 'mp4' };
  assert.equal(await playbackSourceWithSubtitles('nada', source), source);
});
