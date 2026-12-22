import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { PartyState } from './partyTypes';
import { canStartPartyPlayback } from './partyStart.ts';
import { canEditPartyQueue, canEndParty, canKickPartyViewer, canManagePartyQueue, canSteerParty } from './partySteer.ts';

function party(extra: Partial<PartyState> = {}): PartyState {
  return {
    partyId: 'pt',
    seq: 1,
    source: { kind: 'url', title: 't', url: 'https://x.test/a.mp4' },
    playing: false,
    position: 0,
    serverTs: 1,
    byId: 'host',
    byName: 'Ana',
    hostId: 'host',
    createdById: 'host',
    participants: ['host', 'mod', 'view'],
    admins: [{ peerId: 'mod' }],
    ...extra,
  };
}

test('administrador não encerra a sessão e conduz como o anfitrião', () => {
  const session = party();
  assert.equal(canEndParty(session, 'mod', ['host', 'mod']), false);
  assert.equal(canEndParty(session, 'host', ['host', 'mod']), true);
  assert.equal(canStartPartyPlayback(session, 'mod'), true);
  assert.equal(canSteerParty(session, 'mod'), true);
  assert.equal(canManagePartyQueue(session, 'mod'), true);
  assert.equal(canKickPartyViewer(session, 'mod'), true);
  assert.equal(canKickPartyViewer(session, 'view'), false);
  assert.equal(canStartPartyPlayback(session, 'view'), false);
});

test('viewer não controla play/pause nem a fila sem a flag', () => {
  const closed = party();
  assert.equal(canSteerParty(closed, 'view'), false);
  assert.equal(canStartPartyPlayback(closed, 'view'), false);
  assert.equal(canEditPartyQueue(closed, 'view'), false);
  const play = party({ viewersCanPlay: true });
  assert.equal(canSteerParty(play, 'view'), true);
  assert.equal(canStartPartyPlayback(play, 'view'), true);
  assert.equal(canEditPartyQueue(play, 'view'), false);
  const queue = party({ viewersCanQueue: true });
  assert.equal(canEditPartyQueue(queue, 'view'), true);
  assert.equal(canManagePartyQueue(queue, 'view'), false);
  const live = party({
    source: { kind: 'youtube', title: 'Ao vivo', videoId: 'dQw4w9WgXcQ', live: true },
    admins: [],
  });
  assert.equal(canStartPartyPlayback(live, 'view'), true);
  assert.equal(canSteerParty(live, 'view'), false);
});

test('sem quem criou na sala, evento vazio ou com uma pessoa so pode ser encerrado', () => {
  const alone = { createdById: 'host', participants: ['eu'] };
  assert.equal(canEndParty(alone, 'eu', ['eu', 'outro']), true);
  assert.equal(canEndParty({ ...alone, participants: [] }, 'outro', ['eu', 'outro']), true);
  // Outra pessoa assistindo, ou quem criou ainda na sala: nao.
  assert.equal(canEndParty(alone, 'outro', ['eu', 'outro']), false);
  assert.equal(canEndParty(alone, 'eu', ['eu', 'host']), false);
});
