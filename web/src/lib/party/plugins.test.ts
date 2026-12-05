import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ARCHIVE_PLUGIN,
  ARCHIVE_INSTALLED,
  DEFAULT_INSTALLED,
  archiveQuery,
  archiveSearchUrl,
  archiveSources,
  createRemotePlugin,
  fetchManifest,
  loadInstalledPlugins,
  normalizeInstalled,
  parseCatalog,
  parseManifest,
  remoteCatalogUrl,
  saveInstalledPlugins,
  seedDefaultAddons,
  DEFAULT_ADDON_URLS,
  DEFAULT_ADDONS_SEEDED_KEY,
} from './plugins.ts';

const manifest = { schema: 1, id: 'meu-acervo', name: 'Meu acervo', description: 'x', catalog: 'https://x.test/c.json?q={query}' };

test('consulta do Archive fica na coleção livre e limpa operadores', () => {
  assert.equal(archiveQuery(''), 'collection:feature_films AND mediatype:movies AND (format:"h.264" OR format:MPEG4 OR format:WebM)');
  assert.equal(
    archiveQuery('Nosferatu "1922" OR (x)'),
    'collection:feature_films AND mediatype:movies AND (format:"h.264" OR format:MPEG4 OR format:WebM) AND title:(Nosferatu AND 1922 AND x)',
  );
  assert.ok(archiveSearchUrl('').includes('sort%5B%5D=downloads+desc'));
  assert.ok(!archiveSearchUrl('abc').includes('sort'));
});

test('fontes do Archive: H.264, outro MP4 e WebM, sem formatos que não tocam', () => {
  const files = [
    { name: 'a.ogv', format: 'Ogg Video', size: '900' },
    { name: 'a_512kb.mp4', format: '512Kb MPEG4', size: '100' },
    { name: 'a.mp4', format: 'h.264', size: '500000000' },
    { name: 'a.webm', format: 'WebM', size: '800000000' },
  ];
  const sources = archiveSources('id1', files);
  assert.deepEqual(sources.map((s) => s.type), ['mp4', 'webm']);
  assert.equal(sources[0].label, 'MP4 · H.264 · 500 MB');
  assert.equal(sources[0].url, 'https://archive.org/download/id1/a.mp4');
  assert.deepEqual(archiveSources('id1', [{ name: 'a.ogv', format: 'Ogg Video' }]), []);
});

test('busca do Archive traz capa, sinopse e gêneros', async () => {
  const fakeFetch = async (url: string) => ({
    ok: true,
    json: async () =>
      url.includes('advancedsearch')
        ? { response: { docs: [{ identifier: 'nos-1922', title: 'Nosferatu', year: 1922, description: '<p>Horror</p>', subject: ['Terror'] }, { title: 'sem id' }] } }
        : { files: [{ name: 'n.mp4', format: 'h.264', size: '10' }] },
  });
  const items = await ARCHIVE_PLUGIN.search('nosferatu', fakeFetch);
  assert.equal(items.length, 1);
  assert.equal(items[0].poster, 'https://archive.org/services/img/nos-1922');
  assert.equal(items[0].description, 'Horror');
  assert.deepEqual(items[0].genres, ['Terror']);
  const sources = await ARCHIVE_PLUGIN.sources(items[0], fakeFetch);
  assert.equal(sources[0].url, 'https://archive.org/download/nos-1922/n.mp4');
});

test('manifest: exige schema 1, id simples e catálogo http(s)', () => {
  assert.equal(parseManifest(manifest)?.id, 'meu-acervo');
  assert.equal(parseManifest({ ...manifest, schema: 2 }), null);
  assert.equal(parseManifest({ ...manifest, id: 'Meu Acervo' }), null);
  assert.equal(parseManifest({ ...manifest, catalog: 'magnet:?xt=urn:btih:abc' }), null);
  assert.equal(parseManifest({ ...manifest, catalog: 'javascript:alert(1)' }), null);
});

test('catálogo remoto: só fontes diretas mp4/webm, nada de magnet ou torrent', () => {
  const items = parseCatalog({
    items: [
      { id: 'a', title: 'Filme A', year: 1950, sources: [{ label: '480p', url: 'https://x.test/a.mp4', type: 'mp4' }] },
      { id: 'b', title: 'Torrent', sources: [{ label: 'x', url: 'magnet:?xt=urn:btih:abc', type: 'mp4' }] },
      { id: 'c', title: 'MKV', sources: [{ label: 'x', url: 'https://x.test/c.mkv', type: 'mkv' }] },
      { title: 'sem id', sources: [] },
    ],
  });
  assert.deepEqual(items.map((i) => i.id), ['a']);
  assert.equal(items[0].sources?.[0].type, 'mp4');
  assert.deepEqual(parseCatalog(null), []);
});

test('plugin remoto usa o modelo da URL e o fetch injetado', async () => {
  assert.equal(remoteCatalogUrl('https://x.test/c?q={query}', 'a b'), 'https://x.test/c?q=a%20b');
  assert.equal(remoteCatalogUrl('https://x.test/c.json', 'ab'), 'https://x.test/c.json?q=ab');
  const plugin = createRemotePlugin(parseManifest(manifest)!);
  const items = await plugin.search('a', async () => ({
    ok: true,
    json: async () => ({ items: [{ id: 'a', title: 'A', sources: [{ label: 'x', url: 'https://x.test/a.webm', type: 'webm' }] }] }),
  }));
  assert.equal((await plugin.sources(items[0])).length, 1);
});

test('instalar por URL valida o manifest', async () => {
  const ok = await fetchManifest('https://x.test/manifest.json', async () => ({ ok: true, json: async () => manifest }));
  assert.equal(ok.kind, 'remote');
  await fetchManifest('https://x.test/m.json', async () => ({ ok: true, json: async () => ({ nope: 1 }) })).then(
    () => { throw new Error('devia falhar'); },
    (error: Error) => assert.ok(/formato/.test(error.message)),
  );
  await fetchManifest('ftp://x.test/m.json').then(
    () => { throw new Error('devia falhar'); },
    (error: Error) => assert.ok(/endereço/.test(error.message)),
  );
});

test('plugins instalados: começa vazio, guarda e recarrega', () => {
  assert.deepEqual(loadInstalledPlugins({ getItem: () => null }), DEFAULT_INSTALLED);
  assert.deepEqual(loadInstalledPlugins({ getItem: () => '{lixo' }), DEFAULT_INSTALLED);
  const remote = { kind: 'remote' as const, url: 'https://x.test/m.json', manifest: parseManifest(manifest)! };
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
  saveInstalledPlugins([ARCHIVE_INSTALLED, remote, remote], storage);
  const back = loadInstalledPlugins(storage);
  assert.equal(back.length, 1);
  assert.equal(back[0]?.kind, 'remote');
  saveInstalledPlugins([], storage);
  assert.equal(loadInstalledPlugins(storage).length, 0);
  assert.equal(normalizeInstalled([{ kind: 'remote', url: 'magnet:x', manifest }]).length, 0);
});

test('addons de fábrica: instala uma vez, sem duplicar e sem voltar depois de removidos', async () => {
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  const manifestFor = (url: string) => {
    const id = url.includes('nuvio') ? 'com.nuvio.catalog' : url.includes('torrentio') ? 'com.stremio.torrentio.addon' : 'org.stremio.opensubtitlesv3';
    const resource = url.includes('nuvio') ? 'meta' : url.includes('torrentio') ? 'stream' : 'subtitles';
    const config = url.includes('nuvio') ? [{ key: 'language', type: 'text', default: 'en-US' }, { key: 'region', type: 'text', default: 'US' }] : [];
    return { id, version: '1.0.0', name: id, resources: [resource], types: ['movie', 'series'], catalogs: [], config, behaviorHints: { configurable: url.includes('nuvio') } };
  };
  let offline = true;
  const fetchFn = async (url: string) => {
    if (offline && url.includes('torrentio')) return { ok: false, json: async () => null };
    return { ok: true, json: async () => manifestFor(url) };
  };
  // Primeira abertura: entram os que responderem.
  assert.equal(await seedDefaultAddons(fetchFn, storage), 2);
  assert.deepEqual(loadInstalledPlugins(storage).map((p) => (p.kind === 'builtin' ? p.id : p.manifest.id)), ['com.nuvio.catalog', 'org.stremio.opensubtitlesv3']);
  // Sem rede para o Torrentio: fica para a próxima abertura.
  assert.deepEqual(JSON.parse(store.get(DEFAULT_ADDONS_SEEDED_KEY)!), [DEFAULT_ADDON_URLS[0], DEFAULT_ADDON_URLS[2]]);
  offline = false;
  assert.equal(await seedDefaultAddons(fetchFn, storage), 1);
  assert.equal(loadInstalledPlugins(storage).length, 3);
  // O Nuvio guarda o idioma que veio no link.
  const nuvio = loadInstalledPlugins(storage).find((p) => p.kind === 'stremio' && p.manifest.id === 'com.nuvio.catalog');
  assert.equal(nuvio?.kind === 'stremio' ? nuvio.config.language : null, 'pt-BR');
  // A pessoa remove o Nuvio: não volta.
  saveInstalledPlugins(loadInstalledPlugins(storage).filter((p) => !(p.kind === 'stremio' && p.manifest.id === 'com.nuvio.catalog')), storage);
  assert.equal(await seedDefaultAddons(fetchFn, storage), 0);
  assert.equal(loadInstalledPlugins(storage).length, 2);
});

test('Cinemeta instalado de fábrica sai uma vez; instalado à mão fica', async () => {
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  const cinemeta = { kind: 'stremio' as const, url: 'https://v3-cinemeta.strem.io/manifest.json', config: {}, manifest: { id: 'com.linvo.cinemeta', version: '1.0.0', name: 'Cinemeta', resources: ['meta'], types: ['movie'], catalogs: [] } };
  saveInstalledPlugins(normalizeInstalled([cinemeta]), storage);
  store.set(DEFAULT_ADDONS_SEEDED_KEY, JSON.stringify(['https://v3-cinemeta.strem.io/manifest.json', ...DEFAULT_ADDON_URLS]));
  await seedDefaultAddons(async () => ({ ok: false, json: async () => null }), storage);
  assert.equal(loadInstalledPlugins(storage).length, 0);
  // Reinstalado à mão depois: não sai de novo.
  saveInstalledPlugins(normalizeInstalled([cinemeta]), storage);
  await seedDefaultAddons(async () => ({ ok: false, json: async () => null }), storage);
  assert.equal(loadInstalledPlugins(storage).length, 1);
});
