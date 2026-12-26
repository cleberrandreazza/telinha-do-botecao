import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPlayerChromeRegistry, PLAYER_CHROME_IDLE_MS, playerChromeVisible } from './playerChrome.ts';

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

test('o chat segue os controles: some com o último player e fica livre sem player', () => {
  const registry = createPlayerChromeRegistry();
  const [a, b] = [Symbol('a'), Symbol('b')];
  let calls = 0;
  const off = registry.subscribe(() => { calls += 1; });
  assert.equal(registry.visible(), null);
  registry.set(a, true);
  registry.set(b, false);
  assert.equal(registry.visible(), true);
  registry.set(a, false);
  registry.set(a, false);
  assert.equal(registry.visible(), false);
  assert.equal(calls, 3);
  registry.remove(a);
  registry.remove(b);
  assert.equal(registry.visible(), null);
  off();
  registry.set(a, true);
  assert.equal(calls, 5);
});
