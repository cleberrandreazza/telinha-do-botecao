import assert from 'node:assert/strict';
import { test } from 'node:test';
import { comparePeersByNameAndId } from '../components/RoomParticipantsSidebar';
import type { PeerInfo } from './types';

function peer(id: string, nickname: string): PeerInfo {
  return { id, nickname, isSharing: false };
}

test('sorts nicknames in pt-BR order', () => {
  const rows = [peer('2', 'Zé'), peer('1', 'Ana'), peer('3', 'Bruno')].sort(comparePeersByNameAndId);
  assert.deepEqual(rows.map((p) => p.nickname), ['Ana', 'Bruno', 'Zé']);
});

test('breaks ties by id so new peers do not reshuffle equals', () => {
  const rows = [peer('b-id', 'Ana'), peer('a-id', 'Ana')].sort(comparePeersByNameAndId);
  assert.deepEqual(rows.map((p) => p.id), ['a-id', 'b-id']);
});