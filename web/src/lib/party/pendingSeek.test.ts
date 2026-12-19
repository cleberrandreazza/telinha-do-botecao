import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  armPendingSeek,
  displayedPlaybackTime,
  reducePendingSeek,
  shouldHoldRoomSync,
  shouldPaintPlaybackTime,
  type PendingSeekLock,
} from './pendingSeek.ts';

const NOW = 1_000_000;

function lockAt(target: number, overrides: Partial<PendingSeekLock> = {}): PendingSeekLock {
  return {
    targetTime: target,
    fromTime: 12,
    startedAt: NOW,
    confirmed: false,
    committed: true,
    syncHeld: true,
    ...overrides,
  };
}

test('a barra mostra o arraste, depois o clique, e só então o relógio do player', () => {
  assert.equal(displayedPlaybackTime(12, 40, 80), 40);
  assert.equal(displayedPlaybackTime(12, null, 80), 80);
  assert.equal(displayedPlaybackTime(12, null, null), 12);
});

test('timeupdate no trecho antigo não pinta nem solta a trava', () => {
  const pending = lockAt(80);
  const next = reducePendingSeek(pending, { reported: 12.2, roomExpected: 14, now: NOW + 200 });
  assert.equal(next, pending);
  assert.equal(shouldPaintPlaybackTime(next, 12.2, NOW + 200), false);
  assert.equal(shouldHoldRoomSync(next, 14, NOW + 200), true);
});

test('chegar a menos de meio segundo do clique solta a barra', () => {
  const pending = lockAt(80);
  const next = reducePendingSeek(pending, { reported: 80.2, roomExpected: 14, now: NOW + 400 });
  assert.equal(next?.confirmed, true);
  assert.equal(next?.syncHeld, true);
  assert.equal(shouldPaintPlaybackTime(next, 80.2, NOW + 400), true);
  assert.equal(displayedPlaybackTime(80.2, null, null), 80.2);
});

test('o arraste ainda aberto não confirma mesmo se o player passar perto do alvo', () => {
  const dragging = lockAt(80, { committed: false });
  const next = reducePendingSeek(dragging, { reported: 80, roomExpected: 12, now: NOW + 100 });
  assert.equal(next?.confirmed, false);
  assert.equal(shouldPaintPlaybackTime(next, 80, NOW + 100), false);
});

test('depois de confirmar, um timeupdate atrasado no trecho velho não pinta', () => {
  const pending = lockAt(80, { confirmed: true });
  assert.equal(shouldPaintPlaybackTime(pending, 12, NOW + 600), false);
  assert.equal(shouldPaintPlaybackTime(pending, 81.2, NOW + 600), true);
});

test('seeked no trecho novo confirma; seeked no trecho antigo não', () => {
  const pending = lockAt(80);
  const stale = reducePendingSeek(pending, { reported: 12, roomExpected: 12, settledEvent: true, now: NOW + 100 });
  assert.equal(stale?.confirmed, false);
  const landed = reducePendingSeek(pending, { reported: 79.2, roomExpected: 12, settledEvent: true, now: NOW + 100 });
  assert.equal(landed?.confirmed, true);
});

test('a sincronia da sala segue presa até o relógio remoto alcançar o clique', () => {
  const pending = lockAt(80, { confirmed: true });
  assert.equal(shouldHoldRoomSync(pending, 20, NOW + 500), true);
  const caught = reducePendingSeek(pending, { reported: 80.4, roomExpected: 80.6, now: NOW + 700 });
  assert.equal(caught, null);
  assert.equal(shouldHoldRoomSync(caught, 80.6, NOW + 700), false);
});

test('o avanço depois do eco da sala também conta como relógio alcançado', () => {
  const pending = lockAt(80);
  const caught = reducePendingSeek(pending, { reported: 30, roomExpected: 82, now: NOW + 2_000 });
  assert.equal(caught?.syncHeld, false);
  assert.equal(caught?.confirmed, false);
  assert.equal(shouldHoldRoomSync(caught, 82, NOW + 2_000), false);
});

test('timeout solta a trava quando o seek não confirma', () => {
  const pending = lockAt(80);
  const next = reducePendingSeek(pending, { reported: 12, roomExpected: 13, now: NOW + 15_000 });
  assert.equal(next, null);
  assert.equal(shouldPaintPlaybackTime(next, 12, NOW + 2_500), true);
  assert.equal(shouldHoldRoomSync(next, 13, NOW + 2_500), false);
});

test('um novo arraste no mesmo gesto guarda a origem e troca o alvo', () => {
  const down = armPendingSeek(null, 12, false, NOW);
  const moved = armPendingSeek(down, 80, false, NOW + 40);
  const up = armPendingSeek(moved, 80, true, NOW + 80);
  assert.equal(up.fromTime, 12);
  assert.equal(up.targetTime, 80);
  assert.equal(up.committed, true);
  assert.equal(up.syncHeld, true);
});
