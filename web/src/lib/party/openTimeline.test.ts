import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createOpenTimeline } from './openTimeline.ts';

function fakeClock() {
  let now = 1_000;
  return { clock: () => now, advance: (ms: number) => { now += ms; } };
}

test('registra as fases numa linha so', () => {
  const logs: Array<[string, Record<string, unknown>]> = [];
  const timeline = createOpenTimeline((event, detail) => logs.push([event, detail]));
  const { clock, advance } = fakeClock();
  timeline.start('torrent', clock);
  advance(800);
  timeline.mark('motorLocal', { engineWarm: true });
  advance(1200);
  timeline.mark('mpvAberto');
  timeline.mark('mpvAberto');
  advance(500);
  timeline.finish('tocando');
  assert.deepEqual(logs, [['abertura', { tipo: 'torrent', totalMs: 2500, fasesMs: { motorLocal: 800, mpvAberto: 2000, tocando: 2500 }, engineWarm: true }]]);
});

test('sem abertura em andamento nao registra', () => {
  const logs: unknown[] = [];
  const timeline = createOpenTimeline(() => logs.push(1));
  timeline.mark('motorLocal');
  timeline.finish('tocando');
  assert.equal(logs.length, 0);
});

test('nova abertura descarta a anterior e abertura esquecida expira', () => {
  const logs: Array<Record<string, unknown>> = [];
  const timeline = createOpenTimeline((_event, detail) => logs.push(detail));
  const { clock, advance } = fakeClock();
  timeline.start('torrent', clock);
  advance(100);
  timeline.start('torrent', clock);
  advance(300);
  timeline.finish('tocando');
  assert.equal(logs[0]?.totalMs, 300);
  timeline.start('torrent', clock);
  advance(11 * 60_000);
  timeline.finish('tocando');
  assert.equal(logs.length, 1);
});
