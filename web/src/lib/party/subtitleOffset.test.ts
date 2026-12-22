import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SUBTITLE_OFFSET_FINE,
  SUBTITLE_OFFSET_MAX,
  SUBTITLE_OFFSET_STEP,
  applyCueOffset,
  applyCueTiming,
  subtitleScaleLabel,
  formatSubtitleOffset,
  nextSubtitleOffset,
  type ShiftableCue,
} from './subtitleOffset.ts';

test('passo soma e arredonda a 0,1 sem deriva de float', () => {
  let value = 0;
  for (let i = 0; i < 3; i += 1) value = nextSubtitleOffset(value, SUBTITLE_OFFSET_FINE);
  assert.equal(value, 0.3);
  assert.equal(nextSubtitleOffset(0.3, SUBTITLE_OFFSET_STEP), 0.8);
  assert.equal(nextSubtitleOffset(0.1, -SUBTITLE_OFFSET_FINE), 0);
  assert.ok(!Object.is(nextSubtitleOffset(0.1, -0.1), -0));
});

test('limite de mais ou menos 60 s', () => {
  assert.equal(nextSubtitleOffset(59.8, SUBTITLE_OFFSET_STEP), SUBTITLE_OFFSET_MAX);
  assert.equal(nextSubtitleOffset(-59.8, -SUBTITLE_OFFSET_STEP), -SUBTITLE_OFFSET_MAX);
  assert.equal(nextSubtitleOffset(Number.NaN, 0.5), 0.5);
});

test('formatacao com virgula e sinal', () => {
  assert.equal(formatSubtitleOffset(0), '0,0 s');
  assert.equal(formatSubtitleOffset(0.5), '+0,5 s');
  assert.equal(formatSubtitleOffset(-1.2), '\u22121,2 s');
  assert.equal(formatSubtitleOffset(-0.04), '0,0 s');
});

test('aplica e desfaz o offset a partir do tempo original', () => {
  const cues: ShiftableCue[] = [{ startTime: 10, endTime: 12 }, { startTime: 20, endTime: 23 }];
  const originals = new WeakMap<ShiftableCue, { start: number; end: number }>();
  applyCueOffset(cues, 2, originals);
  assert.deepEqual(cues, [{ startTime: 12, endTime: 14 }, { startTime: 22, endTime: 25 }]);
  applyCueOffset(cues, -1.5, originals);
  assert.deepEqual(cues, [{ startTime: 8.5, endTime: 10.5 }, { startTime: 18.5, endTime: 21.5 }]);
  applyCueOffset(cues, 0, originals);
  assert.deepEqual(cues, [{ startTime: 10, endTime: 12 }, { startTime: 20, endTime: 23 }]);
});

test('corta em zero e restaura exatamente', () => {
  const cues: ShiftableCue[] = [{ startTime: 1, endTime: 3 }];
  const originals = new WeakMap<ShiftableCue, { start: number; end: number }>();
  applyCueOffset(cues, -5, originals);
  assert.deepEqual(cues, [{ startTime: 0, endTime: 0 }]);
  applyCueOffset(cues, 0, originals);
  assert.deepEqual(cues, [{ startTime: 1, endTime: 3 }]);
});

test('cues sem lista nao quebram', () => {
  applyCueOffset(null, 1, new WeakMap());
  applyCueOffset(undefined, 1, new WeakMap());
});

test('escala aplica e desfaz a partir do original', () => {
  const cues: ShiftableCue[] = [{ startTime: 100, endTime: 102 }];
  const originals = new WeakMap<ShiftableCue, { start: number; end: number }>();
  applyCueTiming(cues, { offset: 0.5, scale: 1.04 }, originals);
  assert.ok(Math.abs(cues[0].startTime - 104.5) < 1e-9 && Math.abs(cues[0].endTime - 106.58) < 1e-9);
  applyCueTiming(cues, { offset: 0, scale: 1 }, originals);
  assert.deepEqual(cues, [{ startTime: 100, endTime: 102 }]);
});

test('escala com offset negativo corta em zero e restaura', () => {
  const cues: ShiftableCue[] = [{ startTime: 2, endTime: 4 }];
  const originals = new WeakMap<ShiftableCue, { start: number; end: number }>();
  applyCueTiming(cues, { offset: -10, scale: 0.96 }, originals);
  assert.deepEqual(cues, [{ startTime: 0, endTime: 0 }]);
  applyCueOffset(cues, 0, originals);
  assert.deepEqual(cues, [{ startTime: 2, endTime: 4 }]);
});

test('rotulo da escala', () => {
  assert.equal(subtitleScaleLabel(1), null);
  assert.equal(subtitleScaleLabel(25 / 23.976), '25→23,976');
  assert.equal(subtitleScaleLabel(24 / 25), '24→25');
});
