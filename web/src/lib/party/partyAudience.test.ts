import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canSeeParty, partyAudience } from './partyAudience.ts';

const channels = [
  { id: 'vc-geral', kind: 'voice' },
  { id: 'vc-filme', kind: 'party', partyId: 'pt1' },
];

test('audiência ausente ou desconhecida conta como pública', () => {
  assert.equal(partyAudience(undefined), 'room');
  assert.equal(partyAudience('sala'), 'room');
  assert.equal(partyAudience('channel'), 'channel');
});

test('sessão de canal só aparece para quem está nesse canal', () => {
  const party = { partyId: 'pt1', audience: 'channel' as const };
  assert.equal(canSeeParty(party, 'vc-filme', channels), true);
  assert.equal(canSeeParty(party, 'vc-geral', channels), false);
  assert.equal(canSeeParty(party, null, channels), false);
  assert.equal(canSeeParty({ partyId: 'pt1' }, null, channels), true);
});

test('sessão presa a um canal de voz comum aparece para quem está nele', () => {
  const party = { partyId: 'pt2', audience: 'channel' as const, channelId: 'vc-geral' };
  assert.equal(canSeeParty(party, 'vc-geral', channels), true);
  assert.equal(canSeeParty(party, 'vc-filme', channels), false);
  assert.equal(canSeeParty(party, null, channels), false);
});

test('quem criou a sessão vê ela mesmo fora do canal', () => {
  const party = { partyId: 'pt2', audience: 'channel' as const, channelId: 'vc-filme', createdById: 'ana' };
  assert.equal(canSeeParty(party, 'vc-geral', channels, 'ana'), true);
  assert.equal(canSeeParty(party, null, channels, 'ana'), true);
  assert.equal(canSeeParty(party, 'vc-geral', channels, 'bia'), false);
});
