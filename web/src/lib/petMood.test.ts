import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  initialPetTransientMood,
  reducePetTransientMood,
  resolvePetMood,
  type PetTransientMood,
} from './petMood.ts';

function inRoom(generation: number): PetTransientMood {
  return reducePetTransientMood(initialPetTransientMood(), { type: 'room-state', active: true, generation });
}

test('saída explícita ainda pode ativar o adeus triste', () => {
  const state = reducePetTransientMood(inRoom(1), { type: 'sad', generation: 1 });
  assert.equal(state.sad, true);
});

test('sala nova confirmada limpa o adeus da sala anterior', () => {
  const sad = reducePetTransientMood(inRoom(1), { type: 'sad', generation: 1 });
  const next = reducePetTransientMood(sad, { type: 'room-state', active: true, generation: 2 });
  assert.equal(next.sad, false);
});

test('snapshots da mesma sala não limpam um sad em andamento', () => {
  const sad = reducePetTransientMood(inRoom(1), { type: 'sad', generation: 1 });
  const next = reducePetTransientMood(sad, { type: 'room-state', active: true, generation: 1 });
  assert.equal(next.sad, true);
  assert.equal(next.sadToken, sad.sadToken);
});

test('novo evento triste substitui o estado e o token do timer anterior', () => {
  const first = reducePetTransientMood(inRoom(1), { type: 'sad', generation: 1 });
  const second = reducePetTransientMood(first, { type: 'sad', generation: 1 });
  assert.equal(second.sad, true);
  assert.equal(second.sadToken, first.sadToken + 1);
  // O timeout do token antigo não apaga o novo sad.
  assert.equal(reducePetTransientMood(second, { type: 'sad-timeout', token: first.sadToken }).sad, true);
  assert.equal(reducePetTransientMood(second, { type: 'sad-timeout', token: second.sadToken }).sad, false);
});

test('evento triste atrasado da sala antiga é ignorado depois da sala nova', () => {
  const newRoom = reducePetTransientMood(inRoom(1), { type: 'room-state', active: true, generation: 2 });
  const delayed = reducePetTransientMood(newRoom, { type: 'sad', generation: 1 });
  assert.equal(delayed, newRoom);
  assert.equal(delayed.sad, false);
});

test('sad da sala nova que chega antes do snapshot não é apagado pelo snapshot atrasado', () => {
  const earlySad = reducePetTransientMood(inRoom(1), { type: 'sad', generation: 2 });
  assert.equal(earlySad.sad, true);
  const snapshot = reducePetTransientMood(earlySad, { type: 'room-state', active: true, generation: 2 });
  assert.equal(snapshot.sad, true);
});

test('snapshot atrasado da sala antiga não limpa o sad da sala atual', () => {
  const current = reducePetTransientMood(inRoom(1), { type: 'room-state', active: true, generation: 2 });
  const sad = reducePetTransientMood(current, { type: 'sad', generation: 2 });
  const delayed = reducePetTransientMood(sad, { type: 'room-state', active: true, generation: 1 });
  assert.equal(delayed.sad, true);
});

test('reconexão continua tendo prioridade sobre o sad', () => {
  const flags = {
    reconnecting: true,
    sad: false,
    surprised: true,
    hovered: true,
    sharing: true,
    away: false,
    discordCallActive: true,
    roomActive: true,
  };
  assert.equal(resolvePetMood(flags), 'sad');
  assert.equal(resolvePetMood({ ...flags, reconnecting: false, sad: true }), 'sad');
});

test('sair e entrar numa sala nova começa com humor normal', () => {
  const left = reducePetTransientMood(inRoom(1), { type: 'sad', generation: 1 });
  const entered = reducePetTransientMood(left, { type: 'room-state', active: true, generation: 2 });
  assert.equal(entered.sad, false);
  assert.equal(
    resolvePetMood({
      reconnecting: false,
      sad: entered.sad,
      surprised: false,
      hovered: false,
      sharing: false,
      away: false,
      discordCallActive: false,
      roomActive: true,
    }),
    'idle',
  );
});
