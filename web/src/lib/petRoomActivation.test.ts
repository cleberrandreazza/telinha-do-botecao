import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  initialPetRoomActivation,
  petRoomActivationCommand,
  reducePetRoomActivation,
  type PetRoomActivation,
} from './petRoomActivation.ts';

const confirmada: PetRoomActivation = { active: true, restoring: false };

test('início do app sem sala não libera a janela do PET', () => {
  const state = initialPetRoomActivation();
  assert.equal(state.active, false);
  assert.equal(petRoomActivationCommand(state.active, state.active), null);
});

test('criar ou entrar numa sala confirmada libera o PET', () => {
  const state = reducePetRoomActivation(initialPetRoomActivation(), { type: 'room-confirmed' });
  assert.deepEqual(state, { active: true, restoring: false });
});

test('sair ou resetar a sala esconde o PET', () => {
  assert.deepEqual(reducePetRoomActivation(confirmada, { type: 'room-exited' }), { active: false, restoring: false });
});

test('sessão restaurada só libera depois da sala confirmada', () => {
  let state = reducePetRoomActivation(initialPetRoomActivation(), { type: 'restore-started' });
  assert.equal(state.active, false);
  state = reducePetRoomActivation(state, { type: 'screen-changed', screen: 'room' });
  assert.equal(state.active, false);
  state = reducePetRoomActivation(state, { type: 'room-confirmed' });
  assert.equal(state.active, true);
  assert.equal(state.restoring, false);
});

test('Home transitória durante a restauração não conta como saída', () => {
  const restaurando = reducePetRoomActivation(confirmada, { type: 'restore-started' });
  assert.deepEqual(
    reducePetRoomActivation(restaurando, { type: 'screen-changed', screen: 'home' }),
    restaurando,
  );
});

test('Home fora da restauração é uma saída de segurança', () => {
  const state = reducePetRoomActivation(confirmada, { type: 'screen-changed', screen: 'home' });
  assert.equal(state.active, false);
});

test('atualizações de participantes, chat ou mídia não mudam o estado da sala', () => {
  assert.deepEqual(
    reducePetRoomActivation(confirmada, { type: 'screen-changed', screen: 'room' }),
    confirmada,
  );
});

test('o comando para o Rust só é emitido quando o estado muda', () => {
  assert.equal(petRoomActivationCommand(false, true), true);
  assert.equal(petRoomActivationCommand(true, false), false);
  assert.equal(petRoomActivationCommand(true, true), null);
  assert.equal(petRoomActivationCommand(false, false), null);
});
