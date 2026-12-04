import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  nextNormalizeGain,
  NORMALIZE_GAIN_MAX,
  LOUDNESS_TARGET_RMS,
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

test('normalização: live baixa sobe devagar, live alta desce rápido, silêncio não mexe', () => {
  // Live alta (RMS 0,4): o alvo é 0,25×. Em 1 s já desceu bem.
  let g = 1;
  for (let i = 0; i < 10; i += 1) g = nextNormalizeGain(g, 0.4, 100);
  assert.ok(g < 0.4, `desceu para ${g}`);
  // Live baixa (RMS 0,025): o alvo é 4×. Em 1 s sobe pouco; em 20 s chega perto.
  let low = 1;
  for (let i = 0; i < 10; i += 1) low = nextNormalizeGain(low, 0.025, 100);
  assert.ok(low > 1 && low < 2, `subiu devagar para ${low}`);
  for (let i = 0; i < 190; i += 1) low = nextNormalizeGain(low, 0.025, 100);
  assert.ok(low > 3.5 && low <= NORMALIZE_GAIN_MAX, `chegou em ${low}`);
  // Silêncio: o ganho fica onde estava.
  assert.equal(nextNormalizeGain(2, 0.0005, 100), 2);
  // No alvo: não muda.
  assert.ok(Math.abs(nextNormalizeGain(1, LOUDNESS_TARGET_RMS, 100) - 1) < 1e-9);
});
