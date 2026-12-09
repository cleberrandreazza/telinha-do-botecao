import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHAT_MAX_LENGTH, continuesChatGroup, discordAvatarSrc, formatChatTime, isOwnMessage, mergeChatHistory, messagesForChannel, sanitizeChatText } from './chat.ts';

test('texto vazio ou só com espaços fica vazio', () => {
  assert.equal(sanitizeChatText(''), '');
  assert.equal(sanitizeChatText('   '), '');
  assert.equal(sanitizeChatText('  \n\t  '), '');
});

test('remove caracteres de controle do texto', () => {
  const sanitized = sanitizeChatText('ola\u0000 \u0007\u001b mundo');
  assert.equal(sanitized, 'ola  mundo');
  assert.equal(sanitized.includes('\u0000'), false);
  assert.equal(sanitized.includes('\u0007'), false);
  assert.equal(sanitized.includes('\u001b'), false);
});

test('preserva a quebra de linha do texto', () => {
  assert.equal(sanitizeChatText('linha 1\nlinha 2'), 'linha 1\nlinha 2');
});

test('corta texto com mais de 500 caracteres', () => {
  const sanitized = sanitizeChatText('a'.repeat(600));
  assert.equal(sanitized.length, CHAT_MAX_LENGTH);
  assert.equal(sanitized, 'a'.repeat(CHAT_MAX_LENGTH));
});

test('texto com exatamente 500 caracteres permanece intacto', () => {
  const exact = 'b'.repeat(CHAT_MAX_LENGTH);
  assert.equal(sanitizeChatText(exact), exact);
});

test('formatChatTime devolve o horario no formato HH:MM', () => {
  const ts = new Date(2026, 0, 15, 9, 5).getTime();
  assert.equal(formatChatTime(ts), '09:05');
});

test('formatChatTime sempre devolve string no formato HH:MM', () => {
  for (const ts of [0, Date.now(), new Date(2026, 5, 1, 23, 59).getTime()]) {
    assert.ok(/^\d{2}:\d{2}$/.test(formatChatTime(ts)));
  }
});

// ── Identidade da mensagem (F5) ─────────────────────────

test('mesmo clientId com peerId diferente é mensagem minha', () => {
  // Depois do F5 o peerId do servidor mudou, mas o clientId continua o mesmo.
  const message = { from: 'p7', nickname: 'Zé', clientId: 'abc-123' };
  const me = { clientId: 'abc-123', peerId: 'p42', nickname: 'Zé' };

  assert.equal(isOwnMessage(message, me), true);
});

test('clientId diferente NÃO é mensagem minha, mesmo com o mesmo apelido', () => {
  const message = { from: 'p7', nickname: 'Zé', clientId: 'outro' };
  const me = { clientId: 'abc-123', peerId: 'p7', nickname: 'Zé' };

  assert.equal(isOwnMessage(message, me), false);
});

test('sem clientId, o peerId decide', () => {
  const message = { from: 'p7', nickname: 'Zé' };
  const me = { clientId: 'abc-123', peerId: 'p7', nickname: 'Zé' };

  assert.equal(isOwnMessage(message, me), true);
});

test('sem clientId e sem peerId, o apelido é o fallback', () => {
  const message = { from: 'p7', nickname: 'Zé' };
  const me = { clientId: '', peerId: '', nickname: 'Zé' };

  assert.equal(isOwnMessage(message, me), true);
});

test('mensagem de outra pessoa não é minha', () => {
  const message = { from: 'p9', nickname: 'Ana', clientId: 'xyz' };
  const me = { clientId: 'abc-123', peerId: 'p42', nickname: 'Zé' };

  assert.equal(isOwnMessage(message, me), false);
});

test('mensagem sem nenhum dado de identidade não é minha', () => {
  assert.equal(isOwnMessage({}, {}), false);
});

test('a foto da sala só aceita a CDN do Discord', () => {
  assert.equal(
    discordAvatarSrc('https://cdn.discordapp.com/avatars/1576204543526703144/a1b2c3d4.png?size=64'),
    'https://cdn.discordapp.com/avatars/1576204543526703144/a1b2c3d4.png?size=64',
  );
  assert.equal(discordAvatarSrc('https://cdn.discordapp.com/embed/avatars/3.png'), 'https://cdn.discordapp.com/embed/avatars/3.png');
  assert.equal(discordAvatarSrc('https://example.com/avatars/1.png'), undefined);
  assert.equal(discordAvatarSrc('javascript:alert(1)'), undefined);
});

test('clientId em branco é ignorado (cai no peerId)', () => {
  const message = { from: 'p7', nickname: 'Zé', clientId: '   ' };
  const me = { clientId: 'abc-123', peerId: 'p7', nickname: 'Zé' };

  assert.equal(isOwnMessage(message, me), true);
});

test('mensagens seguidas da mesma pessoa, em até 5 minutos, viram um grupo', () => {
  const base = { id: 'a', from: 'p1', nickname: 'zk', text: 'oi', ts: 1_000_000, clientId: 'c1' };
  const next = { ...base, id: 'b', ts: base.ts + 60_000 };
  assert.equal(continuesChatGroup(base, next), true);
  assert.equal(continuesChatGroup(undefined, next), false);
  assert.equal(continuesChatGroup(base, { ...next, clientId: 'c2', nickname: 'Bia' }), false);
  assert.equal(continuesChatGroup(base, { ...next, ts: base.ts + 6 * 60_000 }), false);
  assert.equal(continuesChatGroup({ ...base, notice: 'join' }, next), false);
  assert.equal(continuesChatGroup(base, { ...next, notice: 'leave' }), false);
  // Sem clientId: o apelido decide.
  assert.equal(continuesChatGroup({ ...base, clientId: undefined }, { ...next, clientId: undefined }), true);
});

test('o chat da live mostra só o canal dela e o do assento ainda vê o aviso sem canal', () => {
  const messages = [
    { id: '1', channelId: 'a', text: 'a' },
    { id: '2', channelId: 'b', text: 'b' },
    { id: '3', text: 'entrou' },
  ];
  assert.deepEqual(messagesForChannel(messages, 'a').map((message) => message.id), ['1']);
  assert.deepEqual(messagesForChannel(messages, 'a', true).map((message) => message.id), ['1', '3']);
  assert.deepEqual(messagesForChannel(messages, null), []);
});

test('histórico de um canal não apaga o da outra live', () => {
  const prev = [
    { id: 'a1', channelId: 'a', text: 'velho' },
    { id: 'b1', channelId: 'b', text: 'fica' },
    { id: 'p', channelId: 'a', text: 'pendente', pending: true },
    { id: 'n', text: 'entrou' },
  ];
  const next = mergeChatHistory(prev, [{ id: 'a2', text: 'novo' }], 'a');
  assert.deepEqual(next.map((message) => message.id), ['a2', 'b1', 'p', 'n']);
  assert.equal(next[0]?.channelId, 'a');
  const leftSeat = mergeChatHistory(prev, [], null);
  assert.deepEqual(leftSeat.map((message) => message.id), ['a1', 'b1', 'p']);
});
