import test from 'node:test';
import assert from 'node:assert/strict';
import { addBan, banRemainingMs, formatBanWait, sanitizeKickMinutes } from './moderation.mjs';

test('prazo de expulsão aceita só os valores oferecidos', () => {
  assert.equal(sanitizeKickMinutes(undefined), 0);
  assert.equal(sanitizeKickMinutes(30), 30);
  assert.equal(sanitizeKickMinutes(7), null);
});

test('bloqueio segue o clientId e vence sozinho', () => {
  const bans = new Map();
  addBan(bans, { id: 'p1', clientId: 'c1' }, 5, 0);
  addBan(bans, { id: 'p2', clientId: 'c2' }, 0, 0);
  assert.equal(bans.size, 1);
  // Reconectou com outro id de conexão: continua bloqueado.
  assert.equal(banRemainingMs(bans, { id: 'p9', clientId: 'c1' }, 60_000), 240_000);
  assert.equal(banRemainingMs(bans, { id: 'p2', clientId: 'c2' }, 60_000), 0);
  assert.equal(banRemainingMs(bans, { id: 'p9', clientId: 'c1' }, 300_000), 0);
  assert.equal(bans.size, 0);
});

test('tempo de espera legível', () => {
  assert.equal(formatBanWait(30_000), '1 min');
  assert.equal(formatBanWait(29 * 60_000), '29 min');
  assert.equal(formatBanWait(60 * 60_000), '1 hora');
  assert.equal(formatBanWait(23.5 * 60 * 60_000), '24 horas');
});
