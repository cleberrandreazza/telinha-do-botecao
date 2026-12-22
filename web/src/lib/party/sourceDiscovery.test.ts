import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PartyPlugin } from './plugins.ts';
import { discoverPlaybackSources, fetchHashedSubtitles } from './sourceDiscovery.ts';
import type { StremioInstalled } from './stremio/types.ts';

function addon(id: string, name: string, resources: StremioInstalled['manifest']['resources']): StremioInstalled {
  return {
    kind: 'stremio',
    url: `https://${id}.test/manifest.json`,
    config: {},
    manifest: {
      id,
      version: '1.0.0',
      name,
      description: '',
      resources,
      types: ['movie'],
      catalogs: [],
      config: [],
      behaviorHints: {},
    },
  };
}

const item = {
  id: 'movie:tt123',
  title: 'Example movie',
  stremio: { type: 'movie', id: 'tt123' },
};

const primary: PartyPlugin = {
  id: 'catalog-only',
  name: 'Catalog only',
  description: '',
  async search() { return []; },
  async sources() { return []; },
};

test('descobre fontes em outros addons e ignora addons apenas de catálogo', async () => {
  const streamAddon = addon('streamer', 'Streamer', [{ name: 'stream' }]);
  const catalogOnly = addon('catalog', 'Catalog', [{ name: 'catalog' }]);
  const result = await discoverPlaybackSources(primary, item, [streamAddon, catalogOnly], async (url) => ({
    ok: true,
    json: async () => url.includes('/stream/')
      ? { streams: [{ url: 'https://cdn.test/movie.mp4', title: '1080p' }] }
      : {},
  }));

  assert.equal(result.sources.length, 1);
  assert.equal(result.sources[0]?.source.url, 'https://cdn.test/movie.mp4');
  assert.deepEqual(result.sources[0]?.providers, ['Streamer']);
  assert.equal(result.errors.length, 0);
});

test('deduplica a mesma URL retornada por addons diferentes e preserva os provedores', async () => {
  const addons = [
    addon('streamer-a', 'Streamer A', [{ name: 'stream' }]),
    addon('streamer-b', 'Streamer B', [{ name: 'stream' }]),
  ];
  const result = await discoverPlaybackSources(primary, item, addons, async () => ({
    ok: true,
    json: async () => ({ streams: [{ url: 'https://cdn.test/movie.mp4', title: '1080p' }] }),
  }));

  assert.equal(result.sources.length, 1);
  assert.deepEqual(result.sources[0]?.providers, ['Streamer A', 'Streamer B']);
});

test('mantém torrent infoHash-only como fonte reproduzível no desktop', async () => {
  const streamAddon = addon('torrent-only', 'Torrent only', [{ name: 'stream' }]);
  const result = await discoverPlaybackSources(primary, item, [streamAddon], async () => ({
    ok: true,
    json: async () => ({ streams: [{ infoHash: 'ab'.repeat(20), title: 'Torrent' }] }),
  }));

  assert.equal(result.sources.length, 1);
  assert.equal(result.sources[0]?.source.infoHash, 'ab'.repeat(20));
  assert.equal(result.sources[0]?.source.url, '');
  assert.equal(result.errors.length, 0);
});

test('mostra falha isolada de um addon sem impedir fontes dos demais', async () => {
  const failing = addon('offline', 'Offline', [{ name: 'stream' }]);
  const working = addon('working', 'Working', [{ name: 'stream' }]);
  const result = await discoverPlaybackSources(primary, item, [failing, working], async (url) => ({
    ok: !url.includes('offline.test'),
    json: async () => ({ streams: [{ url: 'https://cdn.test/movie.mp4', title: '1080p' }] }),
  }));

  assert.equal(result.sources.length, 1);
  assert.equal(result.sources[0]?.providers[0], 'Working');
  assert.ok(result.errors.some((entry) => entry.provider === 'Offline'));
});

test('converte ID TMDB em IMDb usando os links do addon de catálogo', async () => {
  const catalogAddon = addon('catalog-addon', 'Catalog addon', [
    { name: 'catalog' },
    { name: 'meta', types: ['movie'], idPrefixes: ['tmdb:'] },
  ]);
  const imdbOnlyStream = addon('imdb-stream', 'IMDb stream', [
    { name: 'stream', types: ['movie'], idPrefixes: ['tt'] },
  ]);
  const catalogPlugin: PartyPlugin = {
    id: 'catalog-addon',
    name: 'Catalog addon',
    description: '',
    async search() { return []; },
    async sources() { return []; },
  };
  const tmdbItem = {
    id: 'movie:tmdb:123',
    title: 'Example movie',
    stremio: { type: 'movie', id: 'tmdb:123' },
  };
  const result = await discoverPlaybackSources(catalogPlugin, tmdbItem, [catalogAddon, imdbOnlyStream], async (url) => ({
    ok: true,
    json: async () => url.includes('/meta/')
      ? {
          meta: {
            id: 'tmdb:123',
            type: 'movie',
            name: 'Example movie',
            links: [{ name: 'IMDb', category: 'imdb', url: 'https://www.imdb.com/title/tt1234567/' }],
          },
        }
      : { streams: [{ url: 'https://cdn.test/movie.mp4', title: '1080p' }] },
  }));

  assert.equal(result.sources.length, 1);
  assert.equal(result.sources[0]?.providers[0], 'IMDb stream');
  assert.equal(result.sources[0]?.source.url, 'https://cdn.test/movie.mp4');
});

test('deduplica o mesmo torrent infoHash retornado por addons diferentes', async () => {
  const addons = [
    addon('torrent-a', 'Torrent A', [{ name: 'stream' }]),
    addon('torrent-b', 'Torrent B', [{ name: 'stream' }]),
    addon('torrent-c', 'Torrent C', [{ name: 'stream' }]),
  ];
  const result = await discoverPlaybackSources(primary, item, addons, async () => ({
    ok: true,
    json: async () => ({ streams: [{ infoHash: 'ab'.repeat(20), title: 'Torrent' }] }),
  }));

  assert.equal(result.sources.length, 1);
  assert.deepEqual(result.sources[0]?.providers, ['Torrent A', 'Torrent B', 'Torrent C']);
  assert.equal(result.errors.length, 0);
});

test('aceita addon exclusivo de legendas e anexa VTT às fontes de outros provedores', async () => {
  const streamAddon = addon('streamer', 'Streamer', [{ name: 'stream' }]);
  const subtitlesAddon = addon('opensubtitles', 'OpenSubtitles', [{ name: 'subtitles', types: ['movie'], idPrefixes: ['tt'] }]);
  const result = await discoverPlaybackSources(primary, item, [streamAddon, subtitlesAddon], async (url) => ({
    ok: true,
    json: async () => url.includes('/subtitles/')
      ? { subtitles: [
          { url: 'https://subs.test/movie.pt-BR.vtt', lang: 'pt-BR' },
          { url: 'https://subs.test/movie.srt', lang: 'pt' },
        ] }
      : { streams: [{ url: 'https://cdn.test/movie.mp4', title: '1080p' }] },
  }));

  assert.equal(result.sources.length, 1);
  assert.deepEqual(result.sources[0]?.source.subtitles, [
    { url: 'https://subs.test/movie.pt-BR.vtt', lang: 'pt-BR', label: 'Português (Brasil)', origin: 'OpenSubtitles' },
    { url: 'https://subs.test/movie.srt', lang: 'pt', label: 'Português (Portugal)', origin: 'OpenSubtitles' },
  ]);
  assert.deepEqual(result.sources[0]?.providers, ['Streamer', 'OpenSubtitles']);
  assert.equal(result.errors.length, 0);
});

test('consulta legendas de série usando o defaultVideoId do episódio', async () => {
  const catalogAddon = addon('catalog-addon', 'Nuvio Catalog Addon', [
    { name: 'catalog' },
    { name: 'meta', types: ['series'], idPrefixes: ['tmdb:'] },
  ]);
  const streamAddon = addon('torrentio', 'Torrentio', [
    { name: 'stream', types: ['series'] },
  ]);
  const subtitlesAddon = addon('opensubtitles', 'OpenSubtitles', [
    { name: 'subtitles', types: ['series'], idPrefixes: ['tt'] },
  ]);
  const catalogPlugin: PartyPlugin = {
    id: 'catalog-addon',
    name: 'Nuvio Catalog Addon',
    description: '',
    async search() { return []; },
    async sources() { return []; },
  };
  const seriesItem = {
    id: 'series:tmdb:123',
    title: 'The Wire',
    stremio: { type: 'series', id: 'tmdb:123' },
  };
  const requested: string[] = [];
  const result = await discoverPlaybackSources(
    catalogPlugin,
    seriesItem,
    [catalogAddon, streamAddon, subtitlesAddon],
    async (url) => {
      requested.push(url);
      if (url.includes('/meta/')) {
        return {
          ok: true,
          json: async () => ({
            meta: {
              id: 'tmdb:123',
              type: 'series',
              name: 'The Wire',
              behaviorHints: { defaultVideoId: 'tt1234567:1:2' },
            },
          }),
        };
      }
      if (url.includes('/stream/')) {
        return { ok: true, json: async () => ({ streams: [{ infoHash: 'ab'.repeat(20), title: 'The.Wire.S01E02.1080p.mkv', behaviorHints: { videoHash: '0123456789abcdef', videoSize: 921910000, filename: 'The.Wire.S01E02.1080p.mkv' } }] }) };
      }
      if (url.includes('/subtitles/series/tt1234567%3A1%3A2/') && url.includes('videoHash=0123456789abcdef') && url.includes('videoSize=921910000') && url.includes('filename=The.Wire.S01E02.1080p.mkv')) {
        return {
          ok: true,
          json: async () => ({ subtitles: [{ url: 'https://subs.test/the-wire.pt.srt', lang: 'pt' }] }),
        };
      }
      return { ok: true, json: async () => ({ subtitles: [{ url: 'https://subs.test/wrong.srt', lang: 'fr' }] }) };
    },
  );

  assert.equal(result.sources.length, 1);
  assert.deepEqual(result.sources[0]?.source.subtitles, [
    { url: 'https://subs.test/the-wire.pt.srt', lang: 'pt', label: 'Português (Portugal)', origin: 'OpenSubtitles' },
  ]);
  assert.ok(requested.some((url) => url.includes('/subtitles/series/tt1234567%3A1%3A2/') && url.includes('videoHash=0123456789abcdef') && url.includes('videoSize=921910000') && url.includes('filename=The.Wire.S01E02.1080p.mkv')));
});

test('fontes alem da 12a tambem recebem legendas, com uma consulta geral por addon', async () => {
  const streamAddon = addon('streamer', 'Streamer', [{ name: 'stream' }]);
  const subtitlesAddon = addon('opensubtitles', 'OpenSubtitles', [{ name: 'subtitles', types: ['movie'], idPrefixes: ['tt'] }]);
  const streams = Array.from({ length: 20 }, (_, index) => ({ url: `https://cdn.test/movie-${index}.mp4`, title: `Fonte ${index}` }));
  let genericCalls = 0;
  const result = await discoverPlaybackSources(primary, item, [streamAddon, subtitlesAddon], async (url) => {
    if (url.includes('/subtitles/') && !url.includes('filename=')) genericCalls += 1;
    return {
      ok: true,
      json: async () => url.includes('/subtitles/')
        ? { subtitles: [{ url: 'https://subs.test/movie.en.srt', lang: 'eng' }] }
        : { streams },
    };
  });

  assert.equal(result.sources.length, 20);
  for (const entry of result.sources) assert.equal(entry.source.subtitles?.length, 1);
  assert.equal(genericCalls, 1);
});

test('legendas pelo hash do arquivo: consulta com videoHash e videoSize e traz pt-BR', async () => {
  const subtitlesAddon = addon('opensubtitles', 'OpenSubtitles', [{ name: 'subtitles', types: ['movie'], idPrefixes: ['tt'] }]);
  const asked: string[] = [];
  const found = await fetchHashedSubtitles(
    { type: 'movie', id: 'tt38973703' },
    { videoHash: 'a79f39a3de8b517d', videoSize: 2461857175 },
    [subtitlesAddon],
    async (url) => {
      asked.push(url);
      return {
        ok: true,
        json: async () => (url.includes('videoHash=a79f39a3de8b517d') && url.includes('videoSize=2461857175')
          ? { subtitles: [{ url: 'https://subs.test/pob', lang: 'pob' }, { url: 'https://subs.test/en', lang: 'eng' }] }
          : { subtitles: [] }),
      };
    },
  );
  assert.equal(asked.length, 1);
  assert.deepEqual(found.map((item) => item.lang), ['pob', 'eng']);
  assert.equal(found[0]?.label, 'Português (Brasil)');
  // O menu mostra de qual addon veio e que combina com o arquivo.
  assert.equal(found[0]?.origin, 'OpenSubtitles');
  assert.equal(found[0]?.matched, true);
});

test('legendas pelo hash ignoram addon que falha e id que o addon nao aceita', async () => {
  const subtitlesAddon = addon('opensubtitles', 'OpenSubtitles', [{ name: 'subtitles', types: ['movie'], idPrefixes: ['tt'] }]);
  const broken = addon('quebrado', 'Quebrado', [{ name: 'subtitles', types: ['movie'] }]);
  const found = await fetchHashedSubtitles(
    { type: 'movie', id: 'tmdb:1469471', lookupIds: ['tmdb:1469471', 'tt38973703'] },
    { videoHash: 'a79f39a3de8b517d', videoSize: 2461857175 },
    [broken, subtitlesAddon],
    async (url) => {
      if (url.includes('quebrado')) throw new Error('rede');
      return { ok: true, json: async () => ({ subtitles: url.includes('tt38973703') ? [{ url: 'https://subs.test/pob', lang: 'pob' }] : [] }) };
    },
  );
  assert.deepEqual(found.map((item) => item.url), ['https://subs.test/pob']);
});
