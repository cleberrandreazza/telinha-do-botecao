import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PLAYER_CHROME_IDLE_MS, playerChromeVisible } from './playerChrome.ts';

test('controles aparecem com o mouse mexendo e somem parado', () => {
  assert.equal(playerChromeVisible({ idle: false, held: false, pinned: false }), true);
  assert.equal(playerChromeVisible({ idle: true, held: false, pinned: false }), false);
});

test('mouse em cima da barra ou menu aberto seguram os controles', () => {
  assert.equal(playerChromeVisible({ idle: true, held: true, pinned: false }), true);
  assert.equal(playerChromeVisible({ idle: true, held: false, pinned: true }), true);
});

test('tempo parado igual para todos os players', () => {
  assert.equal(PLAYER_CHROME_IDLE_MS, 3_000);
});
