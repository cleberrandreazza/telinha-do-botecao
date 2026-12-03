import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildPayloads, isChannelId, postReleaseNote, splitForDiscord, versionFromTag } from './release-note.mjs';

test('versão a partir da tag', () => {
  assert.equal(versionFromTag('v0.1.22'), '0.1.22');
  assert.equal(versionFromTag('0.1.22'), '0.1.22');
  assert.equal(versionFromTag('latest'), null);
  assert.equal(versionFromTag(undefined), null);
});

test('valida o ID do canal', () => {
  assert.equal(isChannelId('1508308532741800136'), true);
  assert.equal(isChannelId('abc'), false);
  assert.equal(isChannelId(''), false);
});

test('texto curto vira uma mensagem só', () => {
  assert.deepEqual(splitForDiscord('# Título\n\nCorpo.'), ['# Título\n\nCorpo.']);
});

test('texto longo é dividido sem passar do limite e sem perder conteúdo', () => {
  const text = Array.from({ length: 40 }, (_, i) => `Parágrafo ${i} ${'x'.repeat(150)}`).join('\n\n');
  const parts = splitForDiscord(text, 1000);
  assert.ok(parts.length > 1);
  assert.ok(parts.every((part) => part.length <= 1000));
  assert.equal(parts.join('\n\n'), text);
});

test('parágrafo gigante sem quebras também é cortado', () => {
  const parts = splitForDiscord('y'.repeat(5000), 1900);
  assert.ok(parts.every((part) => part.length <= 1900));
  assert.equal(parts.join(''), 'y'.repeat(5000));
});

test('payload nunca menciona ninguém e suprime embeds', () => {
  const [payload] = buildPayloads('Oi @everyone', { releaseUrl: 'https://github.com/x/y/releases/tag/v1.0.0' });
  assert.deepEqual(payload.allowed_mentions, { parse: [] });
  assert.equal(payload.flags & 4, 4);
  assert.ok(payload.content.endsWith('<https://github.com/x/y/releases/tag/v1.0.0>'));
});

test('posta cada parte com o token do bot, repete no 429 e devolve os ids', async () => {
  const calls = [];
  let limited = true;
  const fetchImpl = async (url, options) => {
    calls.push({ url, auth: options.headers.Authorization, body: JSON.parse(options.body) });
    if (limited) {
      limited = false;
      return { status: 429, ok: false, json: async () => ({ retry_after: 0.01 }) };
    }
    return { status: 200, ok: true, json: async () => ({ id: `msg-${calls.length}` }) };
  };
  const ids = await postReleaseNote({
    token: ' segredo ',
    channelId: '1508308532741800136',
    markdown: '# Versão\n\nTexto.',
    fetchImpl,
    sleep: async () => {},
  });
  assert.equal(ids.length, 1);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://discord.com/api/v10/channels/1508308532741800136/messages');
  assert.equal(calls[0].auth, 'Bot segredo');
});

test('falha com mensagem clara sem token ou com canal inválido, sem chamar a rede', async () => {
  const fetchImpl = async () => { throw new Error('não devia chamar'); };
  await assert.rejects(postReleaseNote({ token: '', channelId: '1508308532741800136', markdown: 'x', fetchImpl }), /TOKEN/);
  await assert.rejects(postReleaseNote({ token: 't', channelId: 'x', markdown: 'x', fetchImpl }), /CHANNEL_ID/);
});

test('erro do Discord vira exceção sem vazar o token', async () => {
  const fetchImpl = async () => ({ status: 403, ok: false, text: async () => 'Missing Access' });
  await assert.rejects(
    postReleaseNote({ token: 'segredo', channelId: '1508308532741800136', markdown: 'x', fetchImpl }),
    (error) => /403/.test(error.message) && !/segredo/.test(error.message),
  );
});
