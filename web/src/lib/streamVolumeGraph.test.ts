import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  STREAM_VIEWER_GAIN_MAX,
  clampStreamGain,
  gainToPercent,
  percentToGain,
  videoElementMuted,
  volumeSliderFillPercent,
  volumeSliderTrackStyle,
} from './streamVolumeGraph.ts';

test('clamps gain to 0..200%', () => {
  assert.equal(STREAM_VIEWER_GAIN_MAX, 2);
  assert.equal(clampStreamGain(-1), 0);
  assert.equal(clampStreamGain(2.5), 2);
  assert.equal(clampStreamGain(1.5), 1.5);
});

test('converts gain and percent', () => {
  assert.equal(gainToPercent(1), 100);
  assert.equal(gainToPercent(1.5), 150);
  assert.equal(percentToGain(200), 2);
  assert.equal(percentToGain(85), 0.85);
});

test('maps fill position for 0..200% slider', () => {
  assert.equal(volumeSliderFillPercent(1, 2), 50);
  assert.equal(volumeSliderFillPercent(2, 2), 100);
  assert.equal(volumeSliderFillPercent(0.5, 1), 50);
});

test('uses warm (tertiary) gradient above 100% when gainMax is 2', () => {
  const high = volumeSliderTrackStyle(1.5, 2);
  assert.ok(high.includes('--c-tertiary-container'));
  const low = volumeSliderTrackStyle(0.8, 2);
  assert.ok(!low.includes('--c-tertiary-container'));
  assert.ok(volumeSliderTrackStyle(1, 2).includes('50%'));
});
test('com grafo WebAudio o <video> fica sempre mudo (sem áudio duplicado)', () => {
  assert.equal(videoElementMuted(true, false), true);
  assert.equal(videoElementMuted(true, true), true);
  assert.equal(videoElementMuted(false, false), false);
  assert.equal(videoElementMuted(false, true), true);
});
