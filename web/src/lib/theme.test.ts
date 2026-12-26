import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_THEME_PREFERENCE, THEMES, THEME_KEY, contrast, effectiveThemeId, loadThemePreference,
  normalizeThemePreference, parseTriplet, resolveTokens, saveThemePreference, titleBarColors,
} from './theme.ts';

test('todo tema fecha os mesmos tokens do padrão e só usa triplas R G B válidas', () => {
  const base = Object.keys(resolveTokens('dark')).sort();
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

test('o tema Escuro é o padrão e não sobrescreve nada', () => {
  assert.deepEqual(THEMES.find((t) => t.id === 'dark')?.tokens, {});
  assert.equal(DEFAULT_THEME_PREFERENCE.id, 'dark');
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

test('seguir o sistema escolhe Claro ou Escuro, senão vale o tema escolhido', () => {
  assert.equal(effectiveThemeId({ followSystem: true, id: 'ocean' }, true), 'light');
  assert.equal(effectiveThemeId({ followSystem: true, id: 'ocean' }, false), 'dark');
  assert.equal(effectiveThemeId({ followSystem: false, id: 'ocean' }, true), 'ocean');
});

test('barra de título nativa: claro, escuro e doomed', () => {
  const dark = titleBarColors('dark');
  assert.deepEqual(dark, { background: [12, 14, 19], text: [226, 226, 233], dark: true });

  const light = titleBarColors('light');
  assert.deepEqual(light, {
    background: parseTriplet(resolveTokens('light')['background']),
    text: parseTriplet(resolveTokens('light')['on-surface']),
    dark: false,
  });

  const doomed = titleBarColors('doomed');
  assert.deepEqual(doomed, {
    background: [124, 2, 69],
    text: parseTriplet(resolveTokens('doomed')['on-surface']),
    dark: true,
  });
});

test('barra de título nativa: texto legível (>= 4.5) em todos os temas', () => {
  for (const theme of THEMES) {
    const { background, text } = titleBarColors(theme.id);
    const ratio = contrast(text.join(' '), background.join(' '));
    assert.ok(ratio >= 4.5, `${theme.id}: contraste da barra = ${ratio.toFixed(2)}`);
  }
});
