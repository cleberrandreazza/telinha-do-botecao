import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadStableVolumePref, saveStableVolumePref } from './stableVolume.ts';

const KEY = 'botecao-party-stable-volume';

function memory(initial: Record<string, string> = {}) {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
  };
}

function withLocalStorage<T>(value: unknown, run: () => T): T {
  const g = globalThis as Record<string, unknown>;
  const saved = Object.getOwnPropertyDescriptor(g, 'localStorage');
  Object.defineProperty(g, 'localStorage', { value, configurable: true, writable: true });
  try {
    return run();
  } finally {
    if (saved) Object.defineProperty(g, 'localStorage', saved);
    else delete g['localStorage'];
  }
}

test('sem preferência o volume estável fica desligado', () => {
  const storage = memory();
  withLocalStorage(storage, () => {
    assert.equal(loadStableVolumePref(), false);
  });
});

test('só on liga o volume estável', () => {
  for (const value of ['off', 'on ', 'ligado', '']) {
    const storage = memory({ [KEY]: value });
    withLocalStorage(storage, () => {
      assert.equal(loadStableVolumePref(), false, value);
    });
  }
  const storage = memory({ [KEY]: 'on' });
  withLocalStorage(storage, () => {
    assert.equal(loadStableVolumePref(), true);
  });
});

test('salvar guarda on ou off e carregar devolve a escolha', () => {
  const storage = memory();
  withLocalStorage(storage, () => {
    saveStableVolumePref(true);
    assert.equal(storage.data.get(KEY), 'on');
    assert.equal(loadStableVolumePref(), true);
    saveStableVolumePref(false);
    assert.equal(storage.data.get(KEY), 'off');
    assert.equal(loadStableVolumePref(), false);
  });
});

test('sem armazenamento ou com erro fica desligado e não lança', () => {
  withLocalStorage(undefined, () => {
    assert.equal(loadStableVolumePref(), false);
    saveStableVolumePref(true);
  });
  const broken = {
    getItem: () => { throw new Error('sem acesso'); },
    setItem: () => { throw new Error('sem acesso'); },
  };
  withLocalStorage(broken, () => {
    assert.equal(loadStableVolumePref(), false);
    saveStableVolumePref(true);
  });
});
