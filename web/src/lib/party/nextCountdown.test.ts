import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NEXT_IN_QUEUE_MS, nextCountdownKey, secondsUntilNext } from './nextCountdown.ts';

test('contagem vai de 10 a 0 e nao passa dos limites', () => {
  const deadline = 100_000 + NEXT_IN_QUEUE_MS;
  assert.equal(secondsUntilNext(deadline, 100_000), 10);
  assert.equal(secondsUntilNext(deadline, 100_001), 10);
  assert.equal(secondsUntilNext(deadline, 109_001), 1);
  assert.equal(secondsUntilNext(deadline, 110_000), 0);
  assert.equal(secondsUntilNext(deadline, 500_000), 0);
  assert.equal(secondsUntilNext(deadline, 90_000), 10);
});

test('so conta para quem pode pular, com fim confirmado e fila', () => {
  assert.equal(nextCountdownKey({ canNext: false, endedSeq: 4, nextId: 'q1' }), null);
  assert.equal(nextCountdownKey({ canNext: true, endedSeq: null, nextId: 'q1' }), null);
  assert.equal(nextCountdownKey({ canNext: true, endedSeq: 4 }), null);
  assert.equal(nextCountdownKey({ canNext: true, endedSeq: 0, nextId: 'q1' }), '0:q1');
});

test('trocar o primeiro da fila ou terminar outro video recomeca a contagem', () => {
  const first = nextCountdownKey({ canNext: true, endedSeq: 4, nextId: 'q1' });
  assert.ok(first !== nextCountdownKey({ canNext: true, endedSeq: 4, nextId: 'q2' }));
  assert.ok(first !== nextCountdownKey({ canNext: true, endedSeq: 6, nextId: 'q1' }));
});
