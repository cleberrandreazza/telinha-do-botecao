import assert from 'node:assert/strict';
import { test } from 'node:test';
import { externalBrowserUrl } from './externalUrl.ts';

const page = 'https://tauri.localhost/';

test('convite do Discord e GitHub saem para o navegador', () => {
  assert.equal(
    externalBrowserUrl(
      'https://discord.com/oauth2/authorize?client_id=1576204543526703144&permissions=0&scope=bot%20applications.commands',
      page,
    ),
    'https://discord.com/oauth2/authorize?client_id=1576204543526703144&permissions=0&scope=bot%20applications.commands',
  );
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
