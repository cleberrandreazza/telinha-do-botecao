import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  isStalePetWatchSeq,
  matchesPetWatchRequest,
  petExitIsCurrent,
  petWatchAppendsToStage,
  rewatchAction,
  shouldClosePendingPetWatch,
  startsPetExit,
  watchedStageTransition,
} from './petWatchLifecycle.ts';

test('watch do PET: fechar a última live pede o fechamento do PET, sem voltar para Lives', () => {
  assert.equal(watchedStageTransition(1, 0, true), 'close-pet');
});

test('watch do PET: fechar uma live entre várias mantém o palco aberto', () => {
  assert.equal(watchedStageTransition(2, 1, true), 'keep');
  assert.equal(watchedStageTransition(3, 2, true), 'keep');
});

test('watch comum no desktop mantém o comportamento antigo ao fechar a última live', () => {
  assert.equal(watchedStageTransition(1, 0, false), 'back-to-lives');
});

test('abrir a primeira live entra no palco e a montagem vazia não mexe nele', () => {
  assert.equal(watchedStageTransition(0, 1, true), 'open');
  assert.equal(watchedStageTransition(0, 1, false), 'open');
  assert.equal(watchedStageTransition(0, 0, true), 'keep');
  assert.equal(watchedStageTransition(0, 0, false), 'keep');
});

test('pedido de fechamento repetido durante a saída não reinicia a transição', () => {
  assert.equal(startsPetExit('watch', false), true);
  assert.equal(startsPetExit('watch', true), false);
  assert.equal(startsPetExit(null, false), false);
});

test('watch que nunca abriu limpa o pedido pendente correspondente', () => {
  const attempted = { seq: 4, peerId: 'peer-a' };
  assert.equal(shouldClosePendingPetWatch('watch', attempted, attempted), true);
});

test('um pedido mais novo (ou outra ação do PET) não é limpo pelo fechamento antigo', () => {
  const attempted = { seq: 4, peerId: 'peer-a' };
  assert.equal(shouldClosePendingPetWatch('watch', { seq: 5, peerId: 'peer-a' }, attempted), false);
  assert.equal(shouldClosePendingPetWatch('watch', { seq: 4, peerId: 'peer-b' }, attempted), false);
  assert.equal(shouldClosePendingPetWatch('party', attempted, attempted), false);
  assert.equal(shouldClosePendingPetWatch('watch', null, attempted), false);
  assert.equal(matchesPetWatchRequest({ seq: 4, peerId: 'peer-a' }, attempted), true);
});

test('a saída antiga não finaliza uma ação do PET aberta depois dela', () => {
  assert.equal(petExitIsCurrent(1, 1, true), true);
  assert.equal(petExitIsCurrent(1, 2, true), false);
  assert.equal(petExitIsCurrent(1, 2, false), false);
  assert.equal(petExitIsCurrent(1, 1, false), false);
});

test('watch atrasado do PET não sobrescreve o pedido mais novo', () => {
  assert.equal(isStalePetWatchSeq(3, 4), true);
  assert.equal(isStalePetWatchSeq(4, 4), false);
  assert.equal(isStalePetWatchSeq(5, 4), false);
});

test('com live no palco, o novo watch do PET entra na grade sem tirar a atual', () => {
  assert.equal(petWatchAppendsToStage(true, false), true);
  assert.equal(petWatchAppendsToStage(true, true), false);
  assert.equal(petWatchAppendsToStage(false, false), false);
});

test('assistir de novo uma live com vídeo chegando não refaz a conexão', () => {
  assert.equal(rewatchAction([{ readyState: 'live', muted: false }]), 'keep');
  assert.equal(rewatchAction([{ readyState: 'ended', muted: true }, { readyState: 'live', muted: false }]), 'keep');
});

test('assistir de novo recupera a live parada ou sem vídeo', () => {
  assert.equal(rewatchAction([{ readyState: 'live', muted: true }]), 'reconnect');
  assert.equal(rewatchAction([{ readyState: 'ended', muted: false }]), 'request');
  assert.equal(rewatchAction([]), 'request');
});
