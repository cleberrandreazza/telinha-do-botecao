import assert from 'node:assert/strict';
import { test } from 'node:test';
import { voiceSeatAfterSessionLeave } from './partyLeave.ts';

const event = { id: 'vc-filme', kind: 'party' as const, partyId: 'pt1' };
const voice = { id: 'vc-geral', kind: 'voice' as const, partyId: null };
const away = { id: 'vc-ausente', kind: 'away' as const, partyId: null };

test('sair do canal do evento devolve o canal de voz de antes', () => {
  assert.deepEqual(
    voiceSeatAfterSessionLeave({
      sessionId: 'pt1',
      current: event,
      seatBeforeJoin: 'vc-geral',
      eventChannelId: 'vc-filme',
    }),
    { action: 'move', channelId: 'vc-geral' },
  );
});

test('sem canal antes da sessão, a saída pede Ausente', () => {
  assert.deepEqual(
    voiceSeatAfterSessionLeave({
      sessionId: 'pt1',
      current: event,
      seatBeforeJoin: null,
      eventChannelId: 'vc-filme',
    }),
    { action: 'move', channelId: null },
  );
});

test('quem já estava no canal do evento não é movido', () => {
  assert.deepEqual(
    voiceSeatAfterSessionLeave({
      sessionId: 'pt1',
      current: event,
      seatBeforeJoin: 'vc-filme',
      eventChannelId: 'vc-filme',
    }),
    { action: 'stay' },
  );
});

test('o assento local ainda no canal antigo também pede a volta, para passar do puxão', () => {
  assert.deepEqual(
    voiceSeatAfterSessionLeave({
      sessionId: 'pt1',
      current: voice,
      seatBeforeJoin: 'vc-geral',
      eventChannelId: 'vc-filme',
    }),
    { action: 'move', channelId: 'vc-geral' },
  );
});

test('sessão só o canal, num canal de voz, não tira a pessoa do lugar', () => {
  assert.deepEqual(
    voiceSeatAfterSessionLeave({
      sessionId: 'pt1',
      current: voice,
      seatBeforeJoin: 'vc-geral',
      eventChannelId: null,
    }),
    { action: 'stay' },
  );
  assert.deepEqual(
    voiceSeatAfterSessionLeave({
      sessionId: 'pt1',
      current: voice,
      seatBeforeJoin: null,
      eventChannelId: null,
    }),
    { action: 'stay' },
  );
});

test('quem trocou de canal na mão, ou está em outro evento, fica onde está', () => {
  assert.deepEqual(
    voiceSeatAfterSessionLeave({
      sessionId: 'pt1',
      current: { id: 'vc-outro', kind: 'voice', partyId: null },
      seatBeforeJoin: 'vc-geral',
      eventChannelId: 'vc-filme',
    }),
    { action: 'stay' },
  );
  assert.deepEqual(
    voiceSeatAfterSessionLeave({
      sessionId: 'pt1',
      current: { id: 'vc-pt2', kind: 'party', partyId: 'pt2' },
      seatBeforeJoin: 'vc-geral',
      eventChannelId: 'vc-filme',
    }),
    { action: 'stay' },
  );
  assert.deepEqual(
    voiceSeatAfterSessionLeave({
      sessionId: 'pt1',
      current: away,
      seatBeforeJoin: null,
      eventChannelId: null,
    }),
    { action: 'stay' },
  );
  assert.deepEqual(
    voiceSeatAfterSessionLeave({
      sessionId: 'pt1',
      current: null,
      seatBeforeJoin: 'vc-geral',
      eventChannelId: null,
    }),
    { action: 'stay' },
  );
});
