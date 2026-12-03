import assert from 'node:assert/strict';
import { test } from 'node:test';
import { globalShortcutForPttCode, startGlobalPtt } from './globalPtt.ts';

test('teclas comuns viram atalho global; mouse e modificadoras não', () => {
  for (const code of ['KeyV', 'Digit4', 'F8', 'F24', 'Numpad3', 'ArrowUp', 'Space', 'PageDown']) {
    assert.equal(globalShortcutForPttCode(code), code);
  }
  for (const code of ['Mouse2', 'Mouse4', 'ShiftLeft', 'ControlRight', 'AltLeft', 'MetaLeft', 'F25', 'KeyVV', '']) {
    assert.equal(globalShortcutForPttCode(code), null);
  }
});

test('fora do desktop ou com mouse, o PTT global não liga nada', () => {
  let touched = false;
  const handlers = { onPress: () => { touched = true; }, onRelease: () => { touched = true; } };
  const offWeb = startGlobalPtt('KeyV', handlers, () => false);
  const offMouse = startGlobalPtt('Mouse3', handlers, () => true);
  offWeb();
  offMouse();
  assert.equal(touched, false);
});
