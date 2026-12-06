import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fetchManifest, INSTALLED_PLUGINS_KEY, normalizeInstalled, saveInstalledPlugins, withStremioConfig } from '../plugins.ts';
import { createStremioPartyPlugin } from './partyPlugin.ts';
import { addonTransportBase, catalogRequestUrl, decodeAddonConfig, encodeAddonConfig, metaRequestUrl, splitAddonManifestUrl, streamRequestUrl, subtitlesRequestUrl } from './transport.ts';
import { idMatchesPrefixes, parseCatalogResponse, parseStremioManifest, parseStremioMeta } from './validate.ts';

const manifest = {
  id: 'com.nuvio.tmdb.catalogs',
  version: '1.2.0',
  name: 'Nuvio Catalog Addon',
  description: 'Catalog addon for Nuvio powered by TMDB.',
  resources: ['catalog', { name: 'meta', types: ['movie', 'series'], idPrefixes: ['tt', 'tmdb:'] }],
  types: ['movie', 'series'],
  catalogs: [
    { type: 'movie', id: 'trending-movies', name: 'Trending Movies', extra: [{ name: 'skip', isRequired: false }] },
    {
      type: 'movie',
      id: 'popular-movies',
      name: 'Popular Movies',
      extra: [
        { name: 'search', isRequired: false },
        { name: 'skip', isRequired: false },
        { name: 'genre', isRequired: false, options: ['Action', 'Drama'], optionsLimit: 1 },
      ],
    },
  ],
  config: [
    { key: 'language', type: 'text', title: 'Language locale', default: 'en-US', required: true },
    { key: 'region', type: 'text', title: 'Region', default: 'US', required: true },
  ],
  behaviorHints: { configurable: true, adult: false, p2p: false },
};

test('manifest Stremio: resources, catálogos, config e idPrefixes', () => {
  const parsed = parseStremioManifest(manifest);
  if (!parsed) throw new Error('manifest');
  assert.equal(parsed.resources[1]?.idPrefixes?.join(','), 'tt,tmdb:');
  assert.equal(parsed.catalogs[1]?.extra?.[2]?.options?.[0], 'Action');
  assert.equal(parsed.behaviorHints.configurable, true);
  assert.equal(parsed.config[0]?.default, 'en-US');
  assert.equal(parseStremioManifest({ nope: 1 }), null);
  assert.equal(idMatchesPrefixes(['tt', 'tmdb:'], 'tt1877830'), true);
  assert.equal(idMatchesPrefixes(['tt', 'tmdb:'], 'tmdb:485942'), true);
  assert.equal(idMatchesPrefixes(['tt', 'tmdb:'], 'kitsu:1'), false);
});

test('instala addon Stremio que oferece somente legendas', async () => {
  const subtitlesOnlyManifest = {
    id: 'community.opensubtitles',
    version: '1.0.0',
    name: 'OpenSubtitles V3',
    description: 'Legendas de filmes e séries.',
    resources: ['subtitles'],
    types: ['movie', 'series'],
    catalogs: [],
    config: [],
  };
  const installed = await fetchManifest('https://opensubtitles.test/manifest.json', async () => ({
    ok: true,
    json: async () => subtitlesOnlyManifest,
  }));
  assert.equal(installed.kind, 'stremio');
  if (installed.kind !== 'stremio') return;
  assert.equal(installed.manifest.resources[0]?.name, 'subtitles');
  assert.deepEqual(installed.manifest.catalogs, []);
  assert.equal(createStremioPartyPlugin(installed).catalogs?.length, 0);
});

test('config entra na URL antes de manifest.json e as rotas de catálogo e meta', () => {
  const config = { language: 'pt-BR', region: 'BR' };
  const segment = encodeAddonConfig(config);
  assert.equal(segment, 'eyJsYW5ndWFnZSI6InB0LUJSIiwicmVnaW9uIjoiQlIifQ');
  assert.deepEqual(decodeAddonConfig(segment), config);

  const pasted = `https://catalog.nuvio.tv/${segment}/manifest.json`;
  const located = splitAddonManifestUrl(pasted);
  assert.equal(located.manifestUrl, 'https://catalog.nuvio.tv/manifest.json');
  assert.deepEqual(located.config, config);

  const base = addonTransportBase(located.root, config, true);
  assert.equal(base, `https://catalog.nuvio.tv/${segment}`);
  assert.equal(
    catalogRequestUrl(base, 'movie', 'popular-movies', { search: 'batman', genre: 'Action', skip: 20 }),
    `https://catalog.nuvio.tv/${segment}/catalog/movie/popular-movies/search=batman&genre=Action&skip=20.json`,
  );
  assert.equal(catalogRequestUrl(base, 'movie', 'trending-movies'), `https://catalog.nuvio.tv/${segment}/catalog/movie/trending-movies.json`);
  assert.equal(metaRequestUrl(base, 'movie', 'tt1877830'), `https://catalog.nuvio.tv/${segment}/meta/movie/tt1877830.json`);
  assert.equal(metaRequestUrl(base, 'movie', 'tmdb:485942'), `https://catalog.nuvio.tv/${segment}/meta/movie/tmdb%3A485942.json`);
  assert.equal(streamRequestUrl(base, 'movie', 'tt1877830'), `https://catalog.nuvio.tv/${segment}/stream/movie/tt1877830.json`);
  assert.equal(subtitlesRequestUrl(base, 'series', 'tt1877830:1:2', { videoHash: '0123456789abcdef', videoSize: 921910000, filename: 'The Wire S01E02.mkv' }), `https://catalog.nuvio.tv/${segment}/subtitles/series/tt1877830%3A1%3A2/videoHash=0123456789abcdef&videoSize=921910000&filename=The%20Wire%20S01E02.mkv.json`);
});

test('link com JSON percent-encoded não duplica o segmento e recupera o idioma do link', async () => {
  const pasted = 'https://catalog.nuvio.tv/%7B%22language%22%3A%22pt-BR%22%2C%22region%22%3A%22US%22%7D/manifest.json';
  const located = splitAddonManifestUrl(pasted);
  assert.equal(located.manifestUrl, 'https://catalog.nuvio.tv/manifest.json');
  assert.deepEqual(located.config, { language: 'pt-BR', region: 'US' });

  const defaults = { language: 'en-US', region: 'US' };
  const dirtyRoot = pasted.replace(/\/manifest\.json$/i, '');
  assert.equal(addonTransportBase(dirtyRoot, defaults, true), `https://catalog.nuvio.tv/${encodeAddonConfig(defaults)}`);

  const parsed = parseStremioManifest(manifest);
  if (!parsed) throw new Error('manifest');
  const saved = normalizeInstalled([{ kind: 'stremio', url: pasted, manifest, config: defaults }]);
  assert.equal(saved.length, 1);
  if (saved[0]?.kind !== 'stremio') throw new Error('plugin');
  assert.equal(saved[0].url, 'https://catalog.nuvio.tv/manifest.json');
  assert.equal(saved[0].config.language, 'pt-BR');
  assert.equal(saved[0].config.region, 'US');

  const plugin = createStremioPartyPlugin(saved[0]);
  const urls: string[] = [];
  await plugin.catalogs![0]!.load({}, async (url) => {
    urls.push(url);
    return { ok: true, json: async () => ({ metas: [{ id: 'tt16995302', type: 'movie', name: 'A Working Man' }] }) };
  });
  assert.equal(urls[0], `https://catalog.nuvio.tv/${encodeAddonConfig({ language: 'pt-BR', region: 'US' })}/catalog/movie/trending-movies.json`);

  const explicit = normalizeInstalled([{ kind: 'stremio', url: pasted, manifest, config: { language: 'es-ES', region: 'MX' } }]);
  if (explicit[0]?.kind !== 'stremio') throw new Error('plugin');
  assert.equal(explicit[0].config.language, 'es-ES');
  assert.equal(explicit[0].config.region, 'MX');
});

test('instalar pela URL preenche language e region e o catálogo devolve metas', async () => {
  const installed = await fetchManifest('https://catalog.nuvio.tv/manifest.json', async () => ({ ok: true, json: async () => manifest }));
  assert.equal(installed.kind, 'stremio');
  if (installed.kind !== 'stremio') return;
  assert.equal(installed.url, 'https://catalog.nuvio.tv/manifest.json');
  assert.deepEqual(installed.config, { language: 'en-US', region: 'US' });

  const configured = withStremioConfig(installed, { language: 'pt-BR', region: 'BR' });
  const plugin = createStremioPartyPlugin(configured);
  const urls: string[] = [];
  const items = await plugin.catalogs![1]!.load({ query: 'batman', genre: 'Action', skip: 20 }, async (url) => {
    urls.push(url);
    return {
      ok: true,
      json: async () => ({
        metas: [{ id: 'tt1877830', type: 'movie', name: 'The Batman', releaseInfo: '2022', poster: 'https://img.test/p.jpg', background: 'https://img.test/wide.jpg', genres: ['Crime'], description: 'Gotham.' }],
        cacheMaxAge: 3600,
      }),
    };
  });
  assert.ok(/\/catalog\/movie\/popular-movies\/search=batman&genre=Action&skip=20\.json$/.test(urls[0] ?? ''));
  assert.equal(items[0]?.title, 'The Batman');
  assert.equal(items[0]?.poster, 'https://img.test/p.jpg');
  assert.equal(items[0]?.background, 'https://img.test/wide.jpg');
  assert.equal(items[0]?.year, 2022);
  assert.deepEqual(items[0]?.stremio, { type: 'movie', id: 'tt1877830' });

  await plugin.sources(items[0]!, async () => ({ ok: true, json: async () => ({ meta: { id: 'tt1877830', type: 'movie', name: 'The Batman' } }) })).then(
    () => { throw new Error('devia falhar'); },
    (error: Error) => assert.ok(/catálogo e ficha/.test(error.message)),
  );
  await plugin.sources({ ...items[0]!, stremio: { type: 'movie', id: 'kitsu:1' } }, async () => ({ ok: true, json: async () => ({}) })).then(
    () => { throw new Error('devia falhar'); },
    (error: Error) => assert.ok(/não é aceito/.test(error.message)),
  );

  const storage = new Map<string, string>();
  saveInstalledPlugins([configured, configured], { setItem: (key, value) => void storage.set(key, value) });
  const back = normalizeInstalled(JSON.parse(storage.get(INSTALLED_PLUGINS_KEY)!));
  assert.equal(back.length, 1);
  assert.equal(back[0]?.kind, 'stremio');
  if (back[0]?.kind === 'stremio') assert.equal(back[0].config.language, 'pt-BR');
});

test('resposta de catálogo exige metas e aceita o objeto meta', () => {
  let message = '';
  try {
    parseCatalogResponse({ items: [] });
  } catch (error) {
    message = error instanceof Error ? error.message : '';
  }
  assert.ok(/metas/.test(message));
  const parsed = parseCatalogResponse({
    metas: [{ id: 'tmdb:1', type: 'movie', name: 'Batman Ninja', imdbRating: '5.9' }, { id: '', type: 'movie', name: 'inválido' }],
  });
  assert.equal(parsed.metas.length, 1);
  assert.equal(parsed.metas[0]?.id, 'tmdb:1');
});

test('addon com stream oferece MP4, WebM e HLS, e descarta infoHash curto', async () => {
  const withStream = parseStremioManifest({
    ...manifest,
    resources: [...manifest.resources, 'stream'],
  });
  if (!withStream) throw new Error('manifest');
  const plugin = createStremioPartyPlugin({
    kind: 'stremio',
    url: 'https://stream.test/manifest.json',
    manifest: withStream,
    config: { language: 'en-US', region: 'US' },
  });
  const sources = await plugin.sources(
    { id: 'movie:tt1', title: 'A', stremio: { type: 'movie', id: 'tt1' } },
    async (url) => ({
      ok: true,
      json: async () => url.includes('/stream/')
        ? { streams: [{ url: 'https://cdn.test/a.mp4', title: '1080p' }, { infoHash: 'abc', title: 'torrent' }, { url: 'https://cdn.test/a.m3u8', title: 'HLS' }] }
        : { meta: { id: 'tt1', type: 'movie', name: 'A', behaviorHints: { defaultVideoId: 'tt1' } } },
    }),
  );
  assert.deepEqual(sources.map((source) => source.url), ['https://cdn.test/a.mp4', 'https://cdn.test/a.m3u8']);
  assert.deepEqual(sources.map((source) => source.type), ['mp4', 'hls']);
});

test('addon aceita stream HTTP sem extensão e extrai infoHash de magnet', async () => {
  const hash = 'cd'.repeat(20);
  const withStream = parseStremioManifest({
    ...manifest,
    resources: [...manifest.resources, 'stream'],
  });
  if (!withStream) throw new Error('manifest');
  const plugin = createStremioPartyPlugin({
    kind: 'stremio',
    url: 'https://stream.test/manifest.json',
    manifest: withStream,
    config: { language: 'en-US', region: 'US' },
  });
  const sources = await plugin.sources(
    { id: 'movie:tt1', title: 'A', stremio: { type: 'movie', id: 'tt1' } },
    async (url) => ({
      ok: true,
      json: async () => url.includes('/stream/')
        ? {
            streams: [
              { url: 'https://proxy.test/stream/abc123', title: '1080p' },
              { url: `magnet:?xt=urn:btih:${hash}&dn=filme`, title: 'Torrent' },
              { externalUrl: 'https://example.test/watch', title: 'página' },
            ],
          }
        : { meta: { id: 'tt1', type: 'movie', name: 'A', behaviorHints: { defaultVideoId: 'tt1' } } },
    }),
  );
  assert.deepEqual(sources.map((source) => source.url), ['https://proxy.test/stream/abc123', '']);
  assert.equal(sources[1]?.infoHash, hash);
  assert.equal(sources[0]?.type, 'mp4');
});

test('infoHash de 40 hex e legenda vtt entram na fonte', async () => {
  const hash = 'ab'.repeat(20);
  const withStream = parseStremioManifest({
    ...manifest,
    resources: [...manifest.resources, 'stream', 'subtitles'],
  });
  if (!withStream) throw new Error('manifest');
  const plugin = createStremioPartyPlugin({
    kind: 'stremio',
    url: 'https://stream.test/manifest.json',
    manifest: withStream,
    config: { language: 'en-US', region: 'US' },
  });
  const sources = await plugin.sources(
    { id: 'movie:tt1', title: 'A', stremio: { type: 'movie', id: 'tt1' } },
    async (url) => ({
      ok: true,
      json: async () => {
        if (url.includes('/subtitles/')) return { subtitles: [{ url: 'https://cdn.test/extra.vtt', lang: 'es' }, { url: 'https://cdn.test/a.srt', lang: 'en' }] };
        if (url.includes('/stream/')) {
          return {
            streams: [{
              infoHash: hash.toUpperCase(),
              fileIdx: 2,
              title: '1080p',
              subtitles: [{ url: 'https://cdn.test/a.vtt', lang: 'pt-BR' }],
            }],
          };
        }
        return { meta: { id: 'tt1', type: 'movie', name: 'A' } };
      },
    }),
  );
  assert.equal(sources.length, 1);
  assert.equal(sources[0]?.url, '');
  assert.equal(sources[0]?.infoHash, hash);
  assert.equal(sources[0]?.fileIdx, 2);
  assert.deepEqual(sources[0]?.subtitles, [
    { url: 'https://cdn.test/a.vtt', lang: 'pt-BR', label: 'Português (Brasil)' },
    { url: 'https://cdn.test/a.srt', lang: 'en', label: 'Inglês' },
    { url: 'https://cdn.test/extra.vtt', lang: 'es', label: 'Espanhol' },
  ]);
});

test('falha ao buscar legendas não derruba o stream', async () => {
  const withStream = parseStremioManifest({
    ...manifest,
    resources: [...manifest.resources, 'stream', 'subtitles'],
  });
  if (!withStream) throw new Error('manifest');
  const plugin = createStremioPartyPlugin({
    kind: 'stremio',
    url: 'https://stream.test/manifest.json',
    manifest: withStream,
    config: { language: 'en-US', region: 'US' },
  });
  const sources = await plugin.sources(
    { id: 'movie:tt1', title: 'A', stremio: { type: 'movie', id: 'tt1' } },
    async (url) => {
      if (url.includes('/subtitles/')) return { ok: false, json: async () => ({}) };
      return {
        ok: true,
        json: async () => url.includes('/stream/')
          ? { streams: [{ url: 'https://cdn.test/a.mp4', title: '1080p' }] }
          : { meta: { id: 'tt1', type: 'movie', name: 'A' } },
      };
    },
  );
  assert.deepEqual(sources.map((source) => source.url), ['https://cdn.test/a.mp4']);
});

test('episódio pedido não é trocado pelo episódio padrão da série', async () => {
  const withStream = parseStremioManifest({
    ...manifest,
    resources: [...manifest.resources, 'stream'],
  });
  if (!withStream) throw new Error('manifest');
  const plugin = createStremioPartyPlugin({
    kind: 'stremio',
    url: 'https://stream.test/manifest.json',
    manifest: withStream,
    config: { language: 'en-US', region: 'US' },
  });
  const requested: string[] = [];
  const sources = await plugin.sources(
    { id: 'series:tt1:1:2', title: 'Série', stremio: { type: 'series', id: 'tt1:1:2' } },
    async (url) => {
      requested.push(url);
      return {
        ok: true,
        json: async () => url.includes('/stream/')
          ? { streams: [{ url: 'https://cdn.test/e2.mp4', title: '720p' }] }
          : { meta: { id: 'tt1', type: 'series', name: 'Série', behaviorHints: { defaultVideoId: 'tt1:1:1' }, videos: [{ id: 'tt1:1:1', title: 'Um', season: 1, episode: 1 }, { id: 'tt1:1:2', title: 'Dois', season: 1, episode: 2 }] } },
      };
    },
  );
  assert.deepEqual(sources.map((source) => source.url), ['https://cdn.test/e2.mp4']);
  assert.ok(requested.some((url) => url.includes('/stream/series/tt1%3A1%3A2.json')));
  assert.equal(requested.some((url) => url.includes('tt1%3A1%3A1')), false);
});

test('a ficha da série traz as temporadas', async () => {
  const parsed = parseStremioManifest(manifest);
  if (!parsed) throw new Error('manifest');
  const plugin = createStremioPartyPlugin({
    kind: 'stremio',
    url: 'https://stream.test/manifest.json',
    manifest: parsed,
    config: { language: 'en-US', region: 'US' },
  });
  const shape = await plugin.title?.(
    { id: 'series:tt9', title: 'Série', stremio: { type: 'series', id: 'tt9' } },
    async () => ({
      ok: true,
      json: async () => ({
        meta: {
          id: 'tt9',
          type: 'series',
          name: 'Série',
          videos: [
            { id: 'tt9:1:1', title: 'Piloto', season: 1, episode: 1 },
            { id: 'tt9:2:1', title: 'Volta', season: 2, episode: 1 },
          ],
        },
      }),
    }),
  );
  assert.equal(shape?.kind, 'series');
  assert.deepEqual(shape?.episodes.map((episode) => episode.season), [1, 2]);
});

test('vídeo do addon guarda nota numérica e duração', () => {
  const meta = parseStremioMeta({
    id: 'tt9',
    type: 'series',
    name: 'Série',
    videos: [{ id: 'tt9:1:1', title: 'Piloto', season: 1, episode: 1, rating: 8.2, runtime: 63 }],
  });
  assert.equal(meta?.videos?.[0]?.rating, '8.2');
  assert.equal(meta?.videos?.[0]?.runtime, '63');
});

test('stream mantém as quebras de linha do título e aceita description', async () => {
  const { parseStreamResponse } = await import('./validate.ts');
  const parsed = parseStreamResponse({
    streams: [
      { name: 'Torrentio\n1080p', title: 'Filme.2024.1080p\u0007\n👤 12 💾 2 GB', infoHash: 'a'.repeat(40) },
      { name: 'Novo addon', description: 'Outro.Filme.mkv\n💾 1 GB', infoHash: 'b'.repeat(40) },
    ],
  });
  assert.equal(parsed.streams[0]?.title, 'Filme.2024.1080p \n👤 12 💾 2 GB');
  assert.equal(parsed.streams[1]?.description, 'Outro.Filme.mkv\n💾 1 GB');
});
