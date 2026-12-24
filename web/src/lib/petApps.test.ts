import assert from 'node:assert/strict';
import { test } from 'node:test';
import { petAppFromTitle, petAppOptions } from './petApps.ts';

const abertas = ['brave.exe', 'T3 Code (Beta).exe', 'pythonw.exe', 'Discord.exe', 'WindowsTerminal.exe', 'explorer.exe', 'steamwebhelper.exe', 'brave.exe', ''];

test('lista so apps comuns, um por app, com o Discord primeiro', () => {
  assert.deepEqual(petAppOptions(abertas, 'discord.exe', false), [
    { id: 'discord.exe', label: 'Discord' },
    { id: 'brave.exe', label: 'Brave' },
  ]);
});

test('mostrar todos inclui os demais apps abertos', () => {
  const ids = petAppOptions(abertas, 'discord.exe', true).map((app) => app.id);
  assert.equal(ids.length, 7);
  assert.ok(ids.includes('steamwebhelper.exe'));
});

test('app escolhido continua na lista mesmo fechado ou incomum', () => {
  assert.deepEqual(petAppOptions([], 'jogo.exe', false).map((app) => app.label), ['Discord', 'Jogo']);
});

test('titulo salvo por versao antiga vira o app', () => {
  assert.equal(petAppFromTitle('@alex - Discord'), 'discord.exe');
  assert.equal(petAppFromTitle('YouTube Music - Google Chrome'), 'chrome.exe');
  assert.equal(petAppFromTitle('Atomic Engine'), null);
  assert.equal(petAppFromTitle(null), null);
});
