import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Bitfield, pickPiece, pieceCount, pieceLength } from './pieceMap.ts';

test('conta pedaços e o tamanho do último', () => {
  assert.equal(pieceCount(2_500_000, 1_048_576), 3);
  assert.equal(pieceLength(2_500_000, 1_048_576, 0), 1_048_576);
  assert.equal(pieceLength(2_500_000, 1_048_576, 2), 2_500_000 - 2 * 1_048_576);
  assert.equal(pieceLength(2_500_000, 1_048_576, 3), 0);
});

test('bitfield marca, limpa e vai e volta em base64', () => {
  const field = new Bitfield(10);
  field.set(0);
  field.set(9);
  field.set(9);
  assert.equal(field.size, 2);
  assert.equal(field.has(9), true);
  assert.equal(field.has(10), false);
  const copy = Bitfield.fromBase64(field.toBase64(), 10);
  assert.ok(copy);
  assert.equal(copy!.has(0), true);
  assert.equal(copy!.has(5), false);
  assert.equal(copy!.size, 2);
  field.clear(0);
  assert.equal(field.size, 1);
  assert.equal(Bitfield.fromBase64('!!!', 10), null);
  assert.equal(Bitfield.fromBase64(btoa('abc'), 10), null);
});

test('completo quando todos os pedaços chegaram', () => {
  const field = new Bitfield(3);
  [0, 1, 2].forEach((i) => field.set(i));
  assert.equal(field.complete, true);
});

test('pede primeiro o pedaço mais raro que o par tem', () => {
  const local = new Bitfield(4);
  const remote = new Bitfield(4);
  [0, 1, 2, 3].forEach((i) => remote.set(i));
  local.set(0);
  const availability = [5, 3, 1, 2];
  assert.equal(pickPiece(local, remote, new Set(), availability), 2);
  assert.equal(pickPiece(local, remote, new Set([2]), availability), 3);
});

test('ignora o que o par não tem e devolve null sem candidatos', () => {
  const local = new Bitfield(3);
  const remote = new Bitfield(3);
  remote.set(1);
  assert.equal(pickPiece(local, remote, new Set(), [1, 1, 1]), 1);
  assert.equal(pickPiece(local, remote, new Set([1]), [1, 1, 1]), null);
});

test('empate respeita o ponto de partida sorteado', () => {
  const local = new Bitfield(6);
  const remote = new Bitfield(6);
  for (let i = 0; i < 6; i += 1) remote.set(i);
  const availability = [2, 2, 2, 2, 2, 2];
  assert.equal(pickPiece(local, remote, new Set(), availability, 0), 0);
  assert.equal(pickPiece(local, remote, new Set(), availability, 4), 4);
});
