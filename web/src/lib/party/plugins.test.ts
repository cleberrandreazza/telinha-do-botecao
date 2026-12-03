import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ARCHIVE_PLUGIN,
  INSTALLED_PLUGINS_KEY,
  archiveQuery,
  archiveSearchUrl,
  loadInstalledPlugins,
  normalizeInstalled,
  pickArchiveFile,
  saveInstalledPlugins,
} from './plugins.ts';

test('consulta do Archive fica na coleção livre e limpa operadores', () => {
  assert.equal(archiveQuery(''), 'collection:feature_films AND mediatype:movies');
  assert.equal(
    archiveQuery('Nosferatu "1922" OR (x)'),
    'collection:feature_films AND mediatype:movies AND title:(Nosferatu AND 1922 AND x)',
  );
  assert.ok(archiveSearchUrl('').includes('sort%5B%5D=downloads+desc'));
  assert.ok(!archiveSearchUrl('abc').includes('sort'));
});

test('escolhe H.264 em MP4, depois MPEG4, depois WebM', () => {
  const files = [
    { name: 'a.ogv', format: 'Ogg Video', size: '900' },
    { name: 'a_512kb.mp4', format: '512Kb MPEG4', size: '100' },
    { name: 'a.mp4', format: 'h.264', size: '500' },
    { name: 'a.webm', format: 'WebM', size: '800' },
  ];
  assert.equal(pickArchiveFile(files)?.name, 'a.mp4');
  assert.equal(pickArchiveFile(files.filter((f) => f.format !== 'h.264'))?.name, 'a.webm');
  assert.equal(pickArchiveFile([{ name: 'a.ogv', format: 'Ogg Video' }]), null);
});

test('busca e resolução usam o fetch injetado', async () => {
  const calls: string[] = [];
  const fakeFetch = async (url: string) => {
    calls.push(url);
    if (url.includes('advancedsearch')) {
      return { ok: true, json: async () => ({ response: { docs: [{ identifier: 'nos-1922', title: 'Nosferatu', year: 1922 }, { title: 'sem id' }] } }) };
    }
    return { ok: true, json: async () => ({ files: [{ name: 'nos 1922.mp4', format: 'h.264', size: '10' }] }) };
  };
  const items = await ARCHIVE_PLUGIN.search('nosferatu', fakeFetch);
  assert.deepEqual(items, [{ id: 'nos-1922', title: 'Nosferatu', year: 1922 }]);
  const source = await ARCHIVE_PLUGIN.resolve(items[0], fakeFetch);
  assert.equal(source.url, 'https://archive.org/download/nos-1922/nos%201922.mp4');
  assert.equal(source.title, 'Nosferatu (1922)');
  assert.equal(calls.length, 2);
});

test('falha de rede vira erro legível', async () => {
  const bad = async () => ({ ok: false, json: async () => ({}) });
  await ARCHIVE_PLUGIN.search('x', bad).then(
    () => { throw new Error('devia falhar'); },
    (error: Error) => assert.ok(/Archive/.test(error.message)),
  );
});

test('plugins ativos: só ids conhecidos e sem repetir', () => {
  assert.deepEqual(normalizeInstalled(['archive-org', 'archive-org', 'https://x.test', 3]), ['archive-org']);
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
  saveInstalledPlugins(['archive-org'], storage);
  assert.equal(data.get(INSTALLED_PLUGINS_KEY), '["archive-org"]');
  assert.deepEqual(loadInstalledPlugins(storage), ['archive-org']);
  assert.deepEqual(loadInstalledPlugins({ getItem: () => '{lixo' }), []);
});
