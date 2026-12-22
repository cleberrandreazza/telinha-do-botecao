import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isCurrentOfferEpoch, isCurrentOfferOperation, nextOfferEpoch, senderForKind, shouldIgnoreOverlappingOffer } from './roomCommsOffer.ts';

test('offer: a epoch mais nova invalida o trabalho assíncrono da anterior', () => {
  const first = nextOfferEpoch(undefined);
  const second = nextOfferEpoch(first);
  assert.equal(first, 1);
  assert.equal(second, 2);
  assert.equal(isCurrentOfferEpoch(second, first), false);
  assert.equal(isCurrentOfferEpoch(second, second), true);
  assert.equal(isCurrentOfferEpoch(undefined, first), false);
});

test('offer pendente: par que sai invalida a operação mesmo com a epoch intacta', () => {
  const base = { destroyed: false, peerInRoom: true, epochCurrent: true, ownsConnection: true };
  assert.equal(isCurrentOfferOperation(base), true);
  // onPeerLeft remove o par da sala: o acceptOffer que estava aguardando
  // iceConfig não pode mais criar conexão, mesmo antes da epoch mudar.
  assert.equal(isCurrentOfferOperation({ ...base, peerInRoom: false }), false);
});

test('offer pendente: sair da sala avança a epoch e uma offer futura continua maior', () => {
  const pending = nextOfferEpoch(undefined);
  // onPeerLeft avança a epoch guardada para invalidar o trabalho pendente.
  const afterLeave = nextOfferEpoch(pending);
  assert.equal(isCurrentOfferEpoch(afterLeave, pending), false);
  // Se o par voltar, a offer nova ainda é maior que a pendente antiga.
  const afterRejoin = nextOfferEpoch(afterLeave);
  assert.equal(isCurrentOfferEpoch(afterRejoin, pending), false);
  assert.equal(isCurrentOfferEpoch(afterRejoin, afterLeave), false);
  assert.equal(isCurrentOfferEpoch(afterRejoin, afterRejoin), true);
});

test('offer pendente: perder a conexão para outra operação ou destruir o manager invalida', () => {
  const base = { destroyed: false, peerInRoom: true, epochCurrent: true, ownsConnection: true };
  assert.equal(isCurrentOfferOperation({ ...base, ownsConnection: false }), false);
  assert.equal(isCurrentOfferOperation({ ...base, destroyed: true }), false);
});

test('offer sobreposta não derruba a conexão que o iniciador já tem', () => {
  assert.equal(shouldIgnoreOverlappingOffer({
    isInitiator: true,
    hasConnection: true,
    connecting: false,
    connectionState: 'connected',
  }), true);
  assert.equal(shouldIgnoreOverlappingOffer({
    isInitiator: true,
    hasConnection: false,
    connecting: true,
    connectionState: null,
  }), true);
});

test('offer sobreposta não derruba uma conexão em recuperação nem a primeira', () => {
  assert.equal(shouldIgnoreOverlappingOffer({
    isInitiator: true,
    hasConnection: true,
    connecting: false,
    connectionState: 'failed',
  }), false);
  assert.equal(shouldIgnoreOverlappingOffer({
    isInitiator: true,
    hasConnection: true,
    connecting: false,
    connectionState: 'closed',
  }), false);
  assert.equal(shouldIgnoreOverlappingOffer({
    isInitiator: true,
    hasConnection: false,
    connecting: false,
    connectionState: null,
  }), false);
});

test('quem responde sempre aceita a offer, como no navegador e no desktop', () => {
  assert.equal(shouldIgnoreOverlappingOffer({
    isInitiator: false,
    hasConnection: true,
    connecting: true,
    connectionState: 'connected',
  }), false);
});

test('sender: antes da offer aplicada nao ha transceiver, entao nada e criado', () => {
  assert.equal(senderForKind([], 'video'), null);
  assert.equal(senderForKind([], 'audio'), null);
});

test('sender: usa o transceiver negociado da midia pedida', () => {
  const audio = { receiver: { track: { kind: 'audio' } }, sender: { track: null } };
  const video = { receiver: { track: { kind: 'video' } }, sender: { track: null } };
  assert.equal(senderForKind([audio, video], 'video'), video.sender);
  assert.equal(senderForKind([audio, video], 'audio'), audio.sender);
  assert.equal(senderForKind([audio], 'video'), null);
});
