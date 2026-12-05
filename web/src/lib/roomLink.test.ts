import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browserRoomUrl, codeFromPastedText, desktopRoomUrl, normalizeRoomCode, roomCodeFromLocation, roomTargetFromDesktopUrl } from './roomLink.ts';

test('código da URL ignora traço e recusa letra ambígua', () => {
  assert.equal(normalizeRoomCode('ab2-34c'), 'AB234C');
  assert.equal(normalizeRoomCode('IO0000'), null);
  assert.equal(normalizeRoomCode('ABC'), null);
});

test('caminho, atalho do app e query apontam para a sala', () => {
  assert.deepEqual(roomCodeFromLocation('/AB234C', ''), { code: 'AB234C', openApp: false });
  assert.deepEqual(roomCodeFromLocation('/abrir/AB234C', ''), { code: 'AB234C', openApp: true });
  assert.deepEqual(roomCodeFromLocation('/', '?sala=AB234C'), { code: 'AB234C', openApp: false });
  // Link antigo com convite do Discord: o parâmetro é ignorado e a sala abre igual.
  assert.deepEqual(roomCodeFromLocation('/', '?sala=AB234C&ticket=abcdefghij123456'), { code: 'AB234C', openApp: false });
  assert.equal(roomCodeFromLocation('/', ''), null);
  assert.equal(roomCodeFromLocation('/abrir/IO0000', ''), null);
});

test('telinha:// traz o código e ignora parâmetros', () => {
  assert.deepEqual(roomTargetFromDesktopUrl('telinha://sala/AB234C'), { code: 'AB234C' });
  assert.deepEqual(roomTargetFromDesktopUrl('telinha://sala/ab2-34c/?ticket=AbCdEfGhIj123456'), { code: 'AB234C' });
  assert.equal(roomTargetFromDesktopUrl('https://exemplo/sala/AB234C'), null);
});

test('links de convite', () => {
  assert.equal(desktopRoomUrl('AB234C'), 'telinha://sala/AB234C');
  assert.equal(
    browserRoomUrl('https://telinha-do-botecao.vercel.app/', 'AB234C'),
    'https://telinha-do-botecao.vercel.app/AB234C',
  );
});

test('colar link, atalho do app ou código solto devolve o código', () => {
  assert.equal(codeFromPastedText('https://telinha.app/K7P2MX'), 'K7P2MX');
  assert.equal(codeFromPastedText('  https://telinha.app/abrir/k7p-2mx?ticket=abc '), 'K7P2MX');
  assert.equal(codeFromPastedText('https://telinha.app/?sala=K7P2MX'), 'K7P2MX');
  assert.equal(codeFromPastedText('telinha://sala/k7p2mx'), 'K7P2MX');
  assert.equal(codeFromPastedText('Entra aí: https://telinha.app/K7P2MX'), 'K7P2MX');
  assert.equal(codeFromPastedText('k7p-2mx'), 'K7P2MX');
  assert.equal(codeFromPastedText('oi tudo bem'), null);
});

test('link com parâmetros extras é aceito no campo de código, mesmo no meio de uma mensagem', () => {
  const link = 'https://telinha-do-botecao.vercel.app/?sala=ABC234&source=convite';
  assert.equal(codeFromPastedText(link), 'ABC234');
  assert.equal(codeFromPastedText(`Entra aí: ${link} valeu`), 'ABC234');
});
