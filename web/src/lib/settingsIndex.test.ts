import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SECTIONS, SETTING_ITEMS, normalizeSearch, searchSettings } from './settingsIndex.ts';

test('busca ignora acento e maiúsculas e exige todos os termos', () => {
  assert.equal(normalizeSearch('  Câmera '), 'camera');
  assert.equal(searchSettings('camera')[0].section, 'video');
  assert.ok(searchSettings('MICROFONE').some((i) => i.anchor === 'devices'));
  assert.ok(searchSettings('push talk').some((i) => i.anchor === 'ptt'));
  assert.deepEqual(searchSettings('zzzz'), []);
  assert.deepEqual(searchSettings('   '), []);
});

test('título pesa mais que sinônimo', () => {
  const r = searchSettings('tema');
  assert.equal(r[0].anchor, 'theme');
});

test('todo item aponta para uma seção que existe', () => {
  const ids = new Set(SECTIONS.map((s) => s.id));
  for (const item of SETTING_ITEMS) assert.ok(ids.has(item.section), item.anchor);
});
