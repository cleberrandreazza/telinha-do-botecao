import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cornerTaken, isTopExit } from './hoverTitlebar.ts';

test('canto superior direito: controle visível no topo à direita ocupa o canto', () => {
  assert.equal(cornerTaken([], 1280), false);
  assert.equal(cornerTaken([{ top: 0, right: 1280, width: 138, height: 32 }], 1280), true);
  assert.equal(cornerTaken([{ top: 0, right: 1280, width: 0, height: 32 }], 1280), false);
  assert.equal(cornerTaken([{ top: 0, right: 1280, width: 138, height: 0 }], 1280), false);
  assert.equal(cornerTaken([{ top: 40, right: 1280, width: 138, height: 32 }], 1280), false);
  assert.equal(cornerTaken([{ top: 36, right: 1280, width: 138, height: 32 }], 1280), false);
  assert.equal(cornerTaken([{ top: 0, right: 1000, width: 138, height: 32 }], 1280), false);
  assert.equal(cornerTaken([{ top: 0, right: 1220, width: 60, height: 32 }], 1280), false);
  assert.equal(cornerTaken([{ top: 0, right: 1221, width: 60, height: 32 }], 1280), true);
});

test('saída pelo topo: só sem elemento de destino e a até 10 px do topo', () => {
  assert.equal(isTopExit(null, 0), true);
  assert.equal(isTopExit(null, 10), true);
  assert.equal(isTopExit(null, 11), false);
  assert.equal(isTopExit(new EventTarget(), 0), false);
});
