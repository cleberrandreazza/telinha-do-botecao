import assert from 'node:assert/strict';
import { test } from 'node:test';
import { discordReturnUrl, entryClient, readCookie } from './discord-oauth.mjs';

test('lê o cookie da sessão sem misturar com os vizinhos', () => {
  assert.equal(readCookie('a=1; telinha_discord=abc_def-123; b=2', 'telinha_discord'), 'abc_def-123');
  assert.equal(readCookie('', 'telinha_discord'), '');
});

test('o retorno do app leva o código de uso único no esquema telinha', () => {
  const loginCode = 'a'.repeat(43);
  assert.equal(entryClient('desktop'), 'desktop');
  assert.equal(entryClient('outra'), 'browser');
  assert.equal(
    discordReturnUrl({ client: 'desktop', webOrigin: 'https://telinha-do-botecao.vercel.app', roomCode: 'AB234C', loginCode }),
    `telinha://sala/AB234C?discord_code=${loginCode}`,
  );
  assert.equal(
    discordReturnUrl({ client: 'browser', webOrigin: 'https://telinha-do-botecao.vercel.app', roomCode: 'AB234C', loginCode }),
    `https://telinha-do-botecao.vercel.app/?sala=AB234C&source=discord&discord_code=${loginCode}`,
  );
});

test('retorno do login avulso não carrega sala', async () => {
  const { accountReturnUrl, ACCOUNT_ROOM } = await import('./discord-oauth.mjs');
  const loginCode = 'b'.repeat(43);
  assert.match(ACCOUNT_ROOM, /^[A-HJ-NP-Z2-9]{6}$/);
  assert.equal(accountReturnUrl({ client: 'desktop', webOrigin: 'https://x.app', loginCode }), `telinha://sala/ACCT22?discord_code=${loginCode}`);
  assert.equal(
    accountReturnUrl({ client: 'browser', webOrigin: 'https://x.app', loginCode }),
    `https://x.app/?source=discord-account&discord_code=${loginCode}`,
  );
});
