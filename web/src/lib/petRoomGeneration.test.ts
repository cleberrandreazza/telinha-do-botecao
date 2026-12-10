import assert from 'node:assert/strict';
import { test } from 'node:test';
import { capturePetRoomGeneration, petSadPayload } from './petRoomGeneration.ts';
import { initialPetTransientMood, reducePetTransientMood, type PetTransientMood } from './petMood.ts';

const room = (generation: number) => ({ current: generation });

function inRoom(generation: number): PetTransientMood {
  return reducePetTransientMood(initialPetTransientMood(), { type: 'room-state', active: true, generation });
}

test('callback criado na geração 1 continua carimbado como 1 quando a 2 fica ativa', () => {
  const source = room(1);
  const ticket = capturePetRoomGeneration(source);
  source.current = 2;
  // O bilhete é um valor congelado: não acompanha a fonte depois.
  assert.equal(ticket.generation, 1);
  assert.deepEqual(petSadPayload(ticket), { generation: 1 });
});

test('sad atrasado da geração 1 é ignorado depois da geração 2 ativa', () => {
  const source = room(1);
  const delayed = capturePetRoomGeneration(source);
  source.current = 2;
  const active = inRoom(2);
  const payload = petSadPayload(delayed);
  if (!payload) throw new Error('payload do sad ausente');
  const next = reducePetTransientMood(active, { type: 'sad', generation: payload.generation });
  assert.equal(next, active);
  assert.equal(next.sad, false);
});

test('sad da geração 2 atual é aceito', () => {
  const source = room(2);
  const current = capturePetRoomGeneration(source);
  const active = inRoom(2);
  const payload = petSadPayload(current);
  if (!payload) throw new Error('payload do sad ausente');
  const next = reducePetTransientMood(active, { type: 'sad', generation: payload.generation });
  assert.equal(next.sad, true);
});

test('saída explícita usa a geração da sala que está sendo deixada', () => {
  const source = room(1);
  // handleLeaveRoom captura antes de room-exited e de qualquer sala nova.
  const leaving = capturePetRoomGeneration(source);
  source.current = 2;
  assert.equal(leaving.generation, 1);
  assert.deepEqual(petSadPayload(leaving), { generation: 1 });
  // A sala nova não aceita o adeus da anterior.
  const next = reducePetTransientMood(inRoom(2), { type: 'sad', generation: leaving.generation });
  assert.equal(next.sad, false);
});

test('sem bilhete não há payload: o evento não é anunciado como atual', () => {
  assert.equal(petSadPayload(null), null);
  assert.equal(petSadPayload(undefined), null);
});

test('timer e snapshot da mesma sala continuam intactos', () => {
  const source = room(1);
  const ticket = capturePetRoomGeneration(source);
  let state = inRoom(1);
  state = reducePetTransientMood(state, { type: 'sad', generation: ticket.generation });
  const token = state.sadToken;
  // Snapshot da mesma sala não limpa nem reinicia o token.
  state = reducePetTransientMood(state, { type: 'room-state', active: true, generation: 1 });
  assert.equal(state.sad, true);
  assert.equal(state.sadToken, token);
  // Timeout do token antigo não apaga o sad vigente; o do token atual apaga.
  assert.equal(reducePetTransientMood(state, { type: 'sad-timeout', token: token - 1 }).sad, true);
  assert.equal(reducePetTransientMood(state, { type: 'sad-timeout', token }).sad, false);
});
