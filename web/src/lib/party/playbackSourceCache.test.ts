import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PartyPlugin, PluginItem } from './plugins.ts';
import type { PlaybackSourceDiscovery } from './sourceDiscovery.ts';
import {
  dropPlaybackSources,
  loadPlaybackSources,
  peekPlaybackSources,
  playbackSourceKey,
  resetPlaybackSourceCache,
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
