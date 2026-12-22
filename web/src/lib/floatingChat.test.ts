import assert from 'node:assert/strict';
import { test } from 'node:test';
import { floatingChatLayout } from './floatingChat.ts';

test('tela larga: cartao de 340 x 440 no canto', () => {
  const layout = floatingChatLayout({ area: { width: 1200, height: 860 }, aboveBar: false, sidePanel: 0 });
  assert.deepEqual([layout.full, layout.right, layout.bottom, layout.width, layout.height], [false, 12, 12, 340, 440]);
});

test('com a barra do player embaixo, o chat sobe e encolhe para nao cobrir o cabecalho', () => {
  const layout = floatingChatLayout({ area: { width: 1200, height: 520 }, aboveBar: true, sidePanel: 0 });
  assert.equal(layout.bottom, 88);
  assert.equal(layout.height, 520 - 88 - 64);
});

test('com a Fila aberta fica a esquerda dela, se couber', () => {
  const wide = floatingChatLayout({ area: { width: 1200, height: 860 }, aboveBar: true, sidePanel: 360 });
  assert.equal(wide.right, 372);
  assert.equal(wide.fitsBesidePanel, true);
  const narrow = floatingChatLayout({ area: { width: 700, height: 860 }, aboveBar: true, sidePanel: 360 });
  assert.equal(narrow.fitsBesidePanel, false);
  assert.equal(narrow.iconFits, true);
});

test('no celular abre na tela inteira, e a Fila cobre o icone', () => {
  const phone = floatingChatLayout({ area: { width: 390, height: 800 }, aboveBar: false, sidePanel: 0 });
  assert.deepEqual([phone.full, phone.width, phone.height], [true, 390, 800]);
  assert.equal(floatingChatLayout({ area: { width: 390, height: 800 }, aboveBar: false, sidePanel: 360 }).iconFits, false);
});
