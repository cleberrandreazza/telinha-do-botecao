import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stageGridClass } from './stageGrid.ts';

test('stageGridClass ajusta colunas conforme a quantidade de lives', () => {
  assert.ok(stageGridClass(1).includes('grid-cols-1'));
  assert.ok(stageGridClass(2).includes('grid-cols-2'));
  assert.ok(stageGridClass(3).includes('grid-cols-2'));
  assert.ok(stageGridClass(5).includes('grid-cols-3'));
});