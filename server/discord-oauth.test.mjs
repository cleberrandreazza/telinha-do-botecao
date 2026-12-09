import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readCookie } from './discord-oauth.mjs';

test('lê o cookie da sessão sem misturar com os vizinhos', () => {
  assert.equal(readCookie('a=1; telinha_discord=abc_def-123; b=2', 'telinha_discord'), 'abc_def-123');
  assert.equal(readCookie('', 'telinha_discord'), '');
});

test('retorno do login Discord é uma autenticação avulsa e não carrega sala', async () => {
  const { accountReturnUrl, ACCOUNT_ROOM } = await import('./discord-oauth.mjs');
  const loginCode = 'b'.repeat(43);
  assert.match(ACCOUNT_ROOM, /^[A-HJ-NP-Z2-9]{6}$/);
  assert.equal(accountReturnUrl({ client: 'desktop', webOrigin: 'https://x.app', loginCode }), `telinha://sala/ACCT22?discord_code=${loginCode}`);
  assert.equal(
    accountReturnUrl({ client: 'browser', webOrigin: 'https://x.app', loginCode }),
    `https://x.app/?source=discord-account&discord_code=${loginCode}`,
  );
});
