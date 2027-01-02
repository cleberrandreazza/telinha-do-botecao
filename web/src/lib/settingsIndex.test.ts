import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SECTIONS, SETTING_ITEMS, forLinux, forPlatform, normalizeSearch, searchSettings } from './settingsIndex.ts';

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

test('voz e audio aparece no menu e na busca, no desktop e na web', () => {
  for (const desktop of [true, false]) {
    assert.ok(forPlatform(SECTIONS, desktop).some((section) => section.id === 'voice'));
    const found = searchSettings('microfone', forPlatform(SETTING_ITEMS, desktop));
    assert.ok(found.some((item) => item.anchor === 'devices'));
  }
  assert.ok(!forPlatform(SECTIONS, false).some((section) => section.id === 'app'));
});

test('reportar problema fica logo depois de diagnostico e aparece na busca', () => {
  const ids = SECTIONS.map((section) => section.id);
  assert.equal(ids.indexOf('report'), ids.indexOf('diagnostics') + 1);
  assert.ok(searchSettings('reportar problema').some((item) => item.anchor === 'report-problem' && item.section === 'report'));
  assert.ok(searchSettings('issue manual').some((item) => item.anchor === 'report-manual' && item.section === 'report'));
});

test('Linux: some com Pet, Aplicativo e a escolha da barra; fora dele nada muda', () => {
  const sections = forPlatform(SECTIONS, true);
  const items = forPlatform(SETTING_ITEMS, true);
  assert.equal(forLinux(sections, false), sections);
  const ids = forLinux(sections, true).map((entry) => entry.id as string);
  assert.ok(!ids.includes('pet') && !ids.includes('app') && ids.includes('video'));
  const left = forLinux(items, true);
  assert.ok(left.every((item) => item.anchor !== 'titlebar' && (item.section as string) !== 'pet'));
});
