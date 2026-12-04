import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadPartyTorrentSettings, savePartyTorrentSettings } from './torrentSettings.ts';

function memory() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
  };
}

test('sem preferência o torrent não fica guardado e usa a pasta do app', () => {
  const storage = memory();
  assert.deepEqual(loadPartyTorrentSettings(storage), { dir: '', keep: false });
});

test('a pasta e a opção de manter o arquivo voltam do armazenamento', () => {
  const storage = memory();
  savePartyTorrentSettings({ dir: '  D:\\Filmes  ', keep: true }, storage);
  assert.deepEqual(loadPartyTorrentSettings(storage), { dir: 'D:\\Filmes', keep: true });
  savePartyTorrentSettings({ dir: 'D:\\Filmes', keep: false }, storage);
  assert.equal(loadPartyTorrentSettings(storage).keep, false);
});
