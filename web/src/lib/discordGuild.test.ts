import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDiscordGuild } from './discordGuild.ts';

const ICON = 'https://cdn.discordapp.com/icons/111111111111111111/a1b2c3d4.png?size=96';

test('servidor do Discord com nome e foto', () => {
  assert.deepEqual(parseDiscordGuild({ name: ' Botecao ', iconUrl: ICON }), { name: 'Botecao', iconUrl: ICON });
});

test('servidor sem foto mantem o nome', () => {
  assert.deepEqual(parseDiscordGuild({ name: 'Botecao' }), { name: 'Botecao' });
});

test('foto fora da CDN do Discord e descartada', () => {
  for (const iconUrl of ['https://example.com/icons/1/a.png', 'javascript:alert(1)', ICON.replace('https', 'http'), 3]) {
    assert.deepEqual(parseDiscordGuild({ name: 'Botecao', iconUrl }), { name: 'Botecao' });
  }
});

test('servidor antigo nao manda o campo', () => {
  assert.equal(parseDiscordGuild(undefined), null);
  assert.equal(parseDiscordGuild({ iconUrl: ICON }), null);
});
