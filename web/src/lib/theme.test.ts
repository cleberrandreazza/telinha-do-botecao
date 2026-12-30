import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_THEME_PREFERENCE, THEMES, THEME_KEY, contrast, effectiveThemeId, loadThemePreference,
  normalizeThemePreference, parseTriplet, resolveTokens, saveThemePreference, windowBorderColor,
} from './theme.ts';

test('todo tema fecha os mesmos tokens do padrão e só usa triplas R G B válidas', () => {
  const base = Object.keys(resolveTokens('black')).sort();
  for (const theme of THEMES) {
    const tokens = resolveTokens(theme.id);
    assert.deepEqual(Object.keys(tokens).sort(), base, theme.id);
    for (const [name, value] of Object.entries(tokens)) {
      const parts = value.split(' ').map(Number);
      assert.equal(parts.length, 3, `${theme.id}/${name}`);
      assert.ok(parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255), `${theme.id}/${name}: ${value}`);
    }
  }
});

test('contraste legível em todos os temas (WCAG)', () => {
  const pairs: [string, string, number][] = [
    ['on-surface', 'background', 7],
    ['on-surface', 'surface-container-high', 7],
    ['on-surface-variant', 'surface-container', 4.5],
    ['subtle', 'background', 4.5],
    ['subtle', 'surface-container', 4.5],
    ['primary', 'surface-container', 4.5],
    ['primary', 'background', 4.5],
    ['on-primary', 'primary-container', 4.5],
    ['outline', 'background', 3],
  ];
  for (const theme of THEMES) {
    const tokens = resolveTokens(theme.id);
    for (const [fg, bg, min] of pairs) {
      const ratio = contrast(tokens[fg], tokens[bg]);
      assert.ok(ratio >= min, `${theme.id}: ${fg} sobre ${bg} = ${ratio.toFixed(2)} (mínimo ${min})`);
    }
  }
});

test('o tema padrão é Preto e os temas Escuro/Mais escuro não existem mais', () => {
  assert.equal(DEFAULT_THEME_PREFERENCE.id, 'black');
  assert.ok(!THEMES.some((t) => (t.id as string) === 'dark' || (t.id as string) === 'darker'));
  assert.deepEqual(normalizeThemePreference({ id: 'dark' }), DEFAULT_THEME_PREFERENCE);
  assert.deepEqual(normalizeThemePreference({ id: 'darker' }), DEFAULT_THEME_PREFERENCE);
});

test('preferência: salva, restaura e ignora lixo', () => {
  const data: Record<string, string> = {};
  const storage = { getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => { data[k] = v; } };
  assert.deepEqual(loadThemePreference(storage), DEFAULT_THEME_PREFERENCE);
  saveThemePreference({ followSystem: false, id: 'ocean' }, storage);
  assert.deepEqual(loadThemePreference(storage), { followSystem: false, id: 'ocean' });
  data[THEME_KEY] = '{ruim';
  assert.deepEqual(loadThemePreference(storage), DEFAULT_THEME_PREFERENCE);
  assert.deepEqual(normalizeThemePreference({ id: 'inexistente', followSystem: 'sim' }), DEFAULT_THEME_PREFERENCE);
});

test('seguir o sistema escolhe Claro ou Preto, senão vale o tema escolhido', () => {
  assert.equal(effectiveThemeId({ followSystem: true, id: 'ocean' }, true), 'light');
  assert.equal(effectiveThemeId({ followSystem: true, id: 'ocean' }, false), 'black');
  assert.equal(effectiveThemeId({ followSystem: false, id: 'ocean' }, true), 'ocean');
});

test('contorno da janela: fundo do tema, doomed no topo do degradê', () => {
  assert.deepEqual(windowBorderColor('black'), [0, 0, 0]);
  assert.deepEqual(windowBorderColor('light'), parseTriplet(resolveTokens('light')['background']));
  assert.deepEqual(windowBorderColor('doomed'), [124, 2, 69]);
});
