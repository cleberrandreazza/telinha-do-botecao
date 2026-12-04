import assert from 'node:assert/strict';
import { test } from 'node:test';
import { splitLiveLobby } from './liveLobby.ts';

const live = (id: string, viewerCount: number) => ({ peer: { id, nickname: id }, viewerCount });

test('destaque é a live com mais gente e não se repete abaixo', () => {
  const { featured, rest } = splitLiveLobby([live('ana', 1), live('bia', 4), live('caio', 2)]);
  assert.equal(featured?.peer.id, 'bia');
  assert.deepEqual(rest.map((entry) => entry.peer.id), ['caio', 'ana']);
});

test('empate desempata pelo nome; sem lives não há destaque', () => {
  assert.equal(splitLiveLobby([live('zé', 0), live('ana', 0)]).featured?.peer.id, 'ana');
  assert.deepEqual(splitLiveLobby([]), { featured: null, rest: [] });
});
