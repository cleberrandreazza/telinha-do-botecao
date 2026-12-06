import assert from 'node:assert/strict';
import { test } from 'node:test';
import { liveGridColumns, miniLiveLabel, partyJoinClosesLives } from './liveMini.ts';

test('grade de lives fica quase quadrada e aceita mais de 2 lives', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 9, 10, 16, 30].map(liveGridColumns), [1, 1, 2, 2, 2, 3, 3, 4, 4, 4]);
});

test('nome do mini player encurta com várias lives', () => {
  assert.equal(miniLiveLabel([]), '');
  assert.equal(miniLiveLabel(['Maria Fernanda de Albuquerque Santos']), 'Maria Fernanda de Albuquerque Santos');
  assert.equal(miniLiveLabel(['alex', 'zk']), 'alex e zk');
  assert.equal(miniLiveLabel(['alex', 'zk', 'bia', 'caio']), 'alex e mais 3');
});

test('só entrar numa sessão nova fecha as lives', () => {
  assert.equal(partyJoinClosesLives(null, 'p1'), true);
  assert.equal(partyJoinClosesLives('p1', 'p2'), true);
  assert.equal(partyJoinClosesLives('p1', 'p1'), false);
  assert.equal(partyJoinClosesLives('p1', null), false);
  assert.equal(partyJoinClosesLives(null, null), false);
});
