import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_STAGE_MODE, STAGE_MODE_KEY, loadStageMode, normalizeStageMode, saveStageMode } from './stageMode.ts';

function memory(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  };
}

test('valor desconhecido volta para Lives', () => {
  assert.equal(normalizeStageMode('party'), 'party');
  assert.equal(normalizeStageMode('xyz'), DEFAULT_STAGE_MODE);
  assert.equal(normalizeStageMode(null), DEFAULT_STAGE_MODE);
});

test('guarda e reaplica o modo', () => {
  const storage = memory();
  saveStageMode('party', storage);
  assert.equal(storage.getItem(STAGE_MODE_KEY), 'party');
  assert.equal(loadStageMode(storage), 'party');
  assert.equal(loadStageMode(memory({ [STAGE_MODE_KEY]: 'lixo' })), 'lives');
});

test('armazenamento que falha não derruba', () => {
  const broken = { getItem: () => { throw new Error('bloqueado'); }, setItem: () => { throw new Error('bloqueado'); } };
  assert.equal(loadStageMode(broken), 'lives');
  saveStageMode('party', broken);
});
