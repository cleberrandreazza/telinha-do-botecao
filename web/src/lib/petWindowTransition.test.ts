import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  beginPetExit,
  cancelPetExit,
  completePetExit,
  createPetExitState,
  petClosingOverlayCount,
  petContentState,
  petExitSignal,
} from './petWindowTransition.ts';

test('fechar uma transição já fechada conclui na hora, sem animação', () => {
  const started = beginPetExit(createPetExitState(), 7, false);
  const ticket = started.ticket!;
  assert.equal(started.animate, false);
  assert.equal(started.complete, true);
  // O chamador informa a conclusão na hora; repetir o bilhete não notifica de novo.
  const done = completePetExit(started.state, ticket, 7, true);
  assert.equal(done.completed, true);
  assert.equal(completePetExit(done.state, ticket, 7, true).completed, false);
});

test('saída normal de uma ação ativa anima antes de concluir', () => {
  const started = beginPetExit(createPetExitState(), 4, true);
  const ticket = started.ticket!;
  assert.equal(started.animate, true);
  assert.equal(started.complete, false);
  assert.equal(completePetExit(started.state, ticket, 4, true).completed, true);
});

test('uma animação antiga não finaliza um pedido mais novo do PET', () => {
  const started = beginPetExit(createPetExitState(), 1, true);
  const ticket = started.ticket!;
  // Nova ação do PET: o pedido passou a ser 2 antes da animação antiga acabar.
  assert.equal(completePetExit(started.state, ticket, 2, true).completed, false);
});

test('reversão rápida abrir/fechar: só a tentativa mais recente conclui', () => {
  const first = beginPetExit(createPetExitState(), 1, true);
  const firstTicket = first.ticket!;
  const reopened = cancelPetExit(first.state);
  const second = beginPetExit(reopened, 1, true);
  const secondTicket = second.ticket!;
  assert.ok(firstTicket.id !== secondTicket.id);
  assert.equal(completePetExit(second.state, firstTicket, 1, true).completed, false);
  assert.equal(completePetExit(second.state, secondTicket, 1, true).completed, true);
});

test('conclusão repetida do mesmo bilhete notifica uma única vez', () => {
  const started = beginPetExit(createPetExitState(), 3, true);
  const ticket = started.ticket!;
  const done = completePetExit(started.state, ticket, 3, true);
  assert.equal(done.completed, true);
  assert.equal(completePetExit(done.state, ticket, 3, true).completed, false);
});

test('reabrir antes de concluir invalida a conclusão atrasada', () => {
  const started = beginPetExit(createPetExitState(), 5, true);
  const ticket = started.ticket!;
  assert.equal(completePetExit(started.state, ticket, 5, false).completed, false);
});

test('uma saída já ativa não é reiniciada', () => {
  const started = beginPetExit(createPetExitState(), 6, true);
  const ticket = started.ticket!;
  const again = beginPetExit(started.state, 6, true);
  assert.equal(again.ticket?.id, ticket.id);
  assert.equal(again.state.nextId, started.state.nextId);
});

test('um pedido novo invalida a saída ativa do pedido anterior', () => {
  const first = beginPetExit(createPetExitState(), 1, true);
  const second = beginPetExit(first.state, 2, true);
  assert.ok(second.ticket?.id !== first.ticket?.id);
  // O bilhete antigo não finaliza nem é aceito pelo pedido novo.
  assert.equal(completePetExit(second.state, first.ticket!, 2, true).completed, false);
  assert.equal(completePetExit(second.state, second.ticket!, 2, true).completed, true);
});

test('transição já fechada conclui na hora mesmo com saída antiga pendente', () => {
  const first = beginPetExit(createPetExitState(), 1, true);
  // Novo pedido chega quando nada mais está visível: precisa concluir já,
  // sem herdar a animação pendente do pedido anterior.
  const closed = beginPetExit(first.state, 2, false);
  assert.equal(closed.animate, false);
  assert.equal(closed.complete, true);
  assert.equal(closed.state.active?.id, closed.ticket!.id);
  assert.equal(completePetExit(closed.state, first.ticket!, 2, true).completed, false);
  assert.equal(completePetExit(closed.state, closed.ticket!, 2, true).completed, true);
});

test('desmonte durante a saída conclui o pedido atual uma única vez', () => {
  const started = beginPetExit(createPetExitState(), 9, true);
  const ticket = started.ticket!;
  const done = completePetExit(started.state, ticket, 9, true);
  assert.equal(done.completed, true);
  // O callback duplicado do desmonte/da animação não finaliza de novo.
  assert.equal(completePetExit(done.state, ticket, 9, true).completed, false);
});

test('desmonte com pedido mais novo não finaliza a ação mais recente', () => {
  const first = beginPetExit(createPetExitState(), 1, true);
  const second = beginPetExit(first.state, 2, false);
  assert.equal(completePetExit(second.state, first.ticket!, 2, true).completed, false);
});

test('saída animada: keepMounted entrega pelos controls e o modo normal pela presença', () => {
  assert.equal(petExitSignal({ enabled: true, visible: true, keepMounted: true }), 'controls');
  assert.equal(petExitSignal({ enabled: true, visible: true, keepMounted: false }), 'presence');
});

test('sem animação necessária (animateWhen falso), nenhum modo espera animação', () => {
  assert.equal(petExitSignal({ enabled: true, visible: false, keepMounted: true }), 'none');
  assert.equal(petExitSignal({ enabled: true, visible: false, keepMounted: false }), 'none');
});

test('desabilitado não sinaliza saída mesmo que o conteúdo estivesse visível', () => {
  assert.equal(petExitSignal({ enabled: false, visible: true, keepMounted: true }), 'none');
  assert.equal(petExitSignal({ enabled: false, visible: true, keepMounted: false }), 'none');
});

test('Room persistente: só é interativa quando aberta e revelada', () => {
  // Aberta e revelada.
  assert.deepEqual(petContentState(true, true, true), { hidden: false, interactive: true });
  // Fechada: escondida mesmo sem animação pendente.
  assert.deepEqual(petContentState(false, true, true), { hidden: true, interactive: false });
  // Aberta, mas ainda à espera da revelação (`animateWhen` falso).
  assert.deepEqual(petContentState(true, true, false), { hidden: true, interactive: false });
  // Sem PET ativo (`enabled` falso) a espera de revelação não existe.
  assert.deepEqual(petContentState(true, false, false), { hidden: false, interactive: true });
  assert.deepEqual(petContentState(false, false, false), { hidden: true, interactive: false });
});

test('contagem de sobreposições: cada tela aberta conta e a Room persistente não entra', () => {
  const none = {
    joinRoom: false,
    settings: false,
    profileSettings: false,
    desktopPicker: false,
    participants: false,
  };
  assert.equal(petClosingOverlayCount(none), 0);
  for (const key of Object.keys(none) as Array<keyof typeof none>) {
    assert.equal(petClosingOverlayCount({ ...none, [key]: true }), 1, key);
  }
  assert.equal(petClosingOverlayCount({ ...none, settings: true, desktopPicker: true }), 2);
});
