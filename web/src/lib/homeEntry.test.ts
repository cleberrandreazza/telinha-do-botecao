import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  HOME_ENTRY_STORAGE_KEY,
  forgetWebEntry,
  initialHomeEntry,
  readRememberedWebEntry,
  rememberWebEntry,
} from './homeEntry.ts';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
    dump: () => Object.fromEntries(data),
  };
}

function brokenStorage() {
  const fail = () => { throw new Error('storage bloqueado'); };
  return { getItem: fail, setItem: fail, removeItem: fail };
}

test('celular, Mac ou Linux sem app abrem no navegador', () => {
  assert.equal(initialHomeEntry({ canRunDesktopApp: false, hasInvite: false, remembered: false }), 'web');
});

test('quem pode rodar o app começa pelo app', () => {
  assert.equal(initialHomeEntry({ canRunDesktopApp: true, hasInvite: false, remembered: false }), 'app');
});

test('convite abre no navegador mesmo podendo rodar o app', () => {
  assert.equal(initialHomeEntry({ canRunDesktopApp: true, hasInvite: true, remembered: false }), 'web');
});

test('escolha anterior pelo navegador abre no navegador', () => {
  assert.equal(initialHomeEntry({ canRunDesktopApp: true, hasInvite: false, remembered: true }), 'web');
});

test('sem storage a leitura devolve falso', () => {
  assert.equal(readRememberedWebEntry(null), false);
});

test('chave ausente não conta como escolha', () => {
  assert.equal(readRememberedWebEntry(memoryStorage()), false);
});

test('chave com valor "web" conta como escolha do navegador', () => {
  assert.equal(readRememberedWebEntry(memoryStorage({ [HOME_ENTRY_STORAGE_KEY]: 'web' })), true);
});

test('valor diferente de "web" não conta como escolha', () => {
  assert.equal(readRememberedWebEntry(memoryStorage({ [HOME_ENTRY_STORAGE_KEY]: 'app' })), false);
});

test('gravar a escolha grava a chave com valor web', () => {
  const storage = memoryStorage();
  rememberWebEntry(storage);
  assert.deepEqual(storage.dump(), { 'telinha-home-entry': 'web' });
});

test('voltar para o app apaga a chave', () => {
  const storage = memoryStorage({ [HOME_ENTRY_STORAGE_KEY]: 'web' });
  forgetWebEntry(storage);
  assert.deepEqual(storage.dump(), {});
});

test('storage que lança erro não quebra leitura, gravação nem remoção', () => {
  const storage = brokenStorage();
  assert.equal(readRememberedWebEntry(storage), false);
  // Sem try/catch no teste: se a função lançar, o teste falha sozinho.
  rememberWebEntry(storage);
  forgetWebEntry(storage);
});
