import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clearContinueWatching, loadContinueWatching, rememberContinueWatching } from './continueWatching.ts';

test('continuar assistindo só aparece depois de registrar', () => {
  const memory = new Map<string, string>();
  const storage = {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => void memory.set(key, value),
    removeItem: (key: string) => void memory.delete(key),
  };
  assert.deepEqual(loadContinueWatching(storage), []);
  const item = { id: 'series:tt1', title: 'The Wire', year: 2002 };
  rememberContinueWatching({ id: 'nuvio', name: 'Nuvio' }, item, 'The Wire — S1 E2 - The Detail', storage, 10);
  const again = rememberContinueWatching({ id: 'nuvio', name: 'Nuvio' }, item, 'The Wire — S1 E3 - The Buys', storage, 20);
  assert.equal(again.length, 1);
  assert.equal(again[0]?.label, 'The Wire — S1 E3 - The Buys');
  assert.equal(loadContinueWatching(storage)[0]?.item.title, 'The Wire');
  clearContinueWatching(storage);
  assert.deepEqual(loadContinueWatching(storage), []);
});
