import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendPartyLog, partyErrorText, type PartyLogEntry } from './partyLog.ts';

const entry = (event: string): PartyLogEntry => ({ at: 1, level: 'info', event });

test('log da watch party guarda as mais recentes e corta as antigas', () => {
  let list: PartyLogEntry[] = [];
  for (const name of ['a', 'b', 'c', 'd']) list = appendPartyLog(list, entry(name), 3);
  assert.deepEqual(list.map((item) => item.event), ['b', 'c', 'd']);
});

test('texto do erro vem de Error, string do Tauri ou objeto com message', () => {
  assert.equal(partyErrorText(new Error('falhou')), 'falhou');
  assert.equal(partyErrorText('libmpv: seek falhou (código -12)'), 'libmpv: seek falhou (código -12)');
  assert.equal(partyErrorText({ message: 'sem rede' }), 'sem rede');
  assert.equal(partyErrorText({ code: 3 }), '{"code":3}');
});
