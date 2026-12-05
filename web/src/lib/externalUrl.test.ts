import assert from 'node:assert/strict';
import { test } from 'node:test';
import { externalBrowserUrl } from './externalUrl.ts';

const page = 'https://tauri.localhost/';

test('link do GitHub sai para o navegador', () => {
  assert.equal(
    externalBrowserUrl('https://github.com/cleberrandreazza/telinha-do-botecao', page),
    'https://github.com/cleberrandreazza/telinha-do-botecao',
  );
});

test('endereço do próprio app e outros esquemas ficam na janela', () => {
  assert.equal(externalBrowserUrl('/sala/AB234C', page), null);
  assert.equal(externalBrowserUrl('https://tauri.localhost/sala/AB234C', page), null);
  assert.equal(externalBrowserUrl('telinha://sala/AB234C', page), null);
  assert.equal(externalBrowserUrl('javascript:alert(1)', page), null);
});
