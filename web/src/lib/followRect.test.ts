import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRectFollower, SETTLE_MS } from './followRect.ts';

/** Relógio de mentira: cada quadro avança 16 ms. */
function setup(readX: (time: number) => number) {
  let time = 0;
  let pending: (() => void) | null = null;
  const sent: number[] = [];
  const follower = createRectFollower(
    () => ({ x: readX(time), y: 0, width: 100, height: 50 }) as DOMRect,
    (rect) => sent.push(rect.x),
    {
      now: () => time,
      request: (callback) => { pending = callback; return 1; },
      cancel: () => { pending = null; },
    },
  );
  const run = (ms: number) => {
    for (const end = time + ms; time < end && pending;) {
      time += 16;
      const callback: () => void = pending;
      pending = null;
      callback();
    }
  };
  return { follower, sent, run, idle: () => pending === null };
}

test('segue o deslize da troca de tela até a posição final', () => {
  const { follower, sent, run, idle } = setup((time) => 64 + Math.max(0, 16 - time / 20));
  follower.poke();
  run(5_000);
  assert.ok(sent[0]! > 64);
  assert.equal(sent[sent.length - 1], 64);
  assert.ok(idle());
});

test('parado, envia uma vez e para de medir', () => {
  const { follower, sent, run, idle } = setup(() => 64);
  follower.poke();
  run(SETTLE_MS + 100);
  assert.deepEqual(sent, [64]);
  assert.ok(idle());
  follower.poke();
  run(SETTLE_MS + 100);
  assert.deepEqual(sent, [64, 64]);
});

test('stop cancela a medição pendente', () => {
  const { follower, sent, run } = setup(() => 64);
  follower.poke();
  follower.stop();
  run(100);
  assert.deepEqual(sent, []);
});
