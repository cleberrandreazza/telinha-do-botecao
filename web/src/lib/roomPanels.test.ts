import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_ROOM_PANELS, ROOM_PANELS_KEY, chatIsVisible, loadRoomPanels, normalizeRoomPanels, saveRoomPanels } from './roomPanels.ts';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = { ...initial };
  return {
    data,
    getItem: (key: string) => (key in data ? data[key] : null),
    setItem: (key: string, value: string) => { data[key] = value; },
  };
}

test('sem nada salvo, os painéis começam abertos', () => {
  assert.deepEqual(loadRoomPanels(memoryStorage()), DEFAULT_ROOM_PANELS);
  assert.deepEqual(loadRoomPanels(null), DEFAULT_ROOM_PANELS);
});

test('salva e restaura o último estado de cada painel', () => {
  const storage = memoryStorage();
  saveRoomPanels({ leftCollapsed: true, chatCollapsed: false }, storage);
  assert.deepEqual(loadRoomPanels(storage), { leftCollapsed: true, chatCollapsed: false });
  saveRoomPanels({ leftCollapsed: true, chatCollapsed: true }, storage);
  assert.deepEqual(loadRoomPanels(storage), { leftCollapsed: true, chatCollapsed: true });
});

test('valor corrompido ou de tipo errado cai no padrão', () => {
  assert.deepEqual(loadRoomPanels(memoryStorage({ [ROOM_PANELS_KEY]: '{oops' })), DEFAULT_ROOM_PANELS);
  assert.deepEqual(normalizeRoomPanels({ leftCollapsed: 'sim', chatCollapsed: 1 }), DEFAULT_ROOM_PANELS);
  assert.deepEqual(normalizeRoomPanels({ chatCollapsed: true }), { leftCollapsed: false, chatCollapsed: true });
});

test('armazenamento que lança erro não derruba a sala', () => {
  const broken = { getItem() { throw new Error('bloqueado'); }, setItem() { throw new Error('cheio'); } };
  assert.deepEqual(loadRoomPanels(broken), DEFAULT_ROOM_PANELS);
  saveRoomPanels({ leftCollapsed: true, chatCollapsed: true }, broken); // não pode lançar
});

test('no computador o chat lateral aberto conta como chat visível', () => {
  assert.equal(chatIsVisible(true, false, false), true);
  assert.equal(chatIsVisible(true, true, false), false);
  // O painel do celular não existe na tela larga.
  assert.equal(chatIsVisible(true, true, true), false);
});

test('no celular só o painel por cima conta', () => {
  assert.equal(chatIsVisible(false, false, false), false);
  assert.equal(chatIsVisible(false, false, true), true);
});
