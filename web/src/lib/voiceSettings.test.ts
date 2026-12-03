import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_VOICE_SETTINGS,
  formatPttKeybind,
  mouseButtonToPttCode,
  normalizeVoiceSettings,
  voicePercentToGain,
} from './voiceSettings.ts';

test('botões do mouse não colidem e esquerdo/direito não são atribuíveis', () => {
  assert.equal(mouseButtonToPttCode(0), null);
  assert.equal(mouseButtonToPttCode(2), null);
  const codes = [1, 3, 4].map((b) => mouseButtonToPttCode(b));
  assert.deepEqual(codes, ['Mouse2', 'Mouse3', 'Mouse4']);
  assert.equal(new Set(codes).size, 3);
  assert.equal(formatPttKeybind('Mouse3'), 'MOUSE4');
});

test('normalizeVoiceSettings aplica limites e padrões', () => {
  const s = normalizeVoiceSettings({ inputVolume: 999, outputVolume: -5, pttReleaseDelayMs: 5000, pttKeybind: '' });
  assert.equal(s.inputVolume, 200);
  assert.equal(s.outputVolume, 0);
  assert.equal(s.pttReleaseDelayMs, 1000);
  assert.equal(s.pttKeybind, DEFAULT_VOICE_SETTINGS.pttKeybind);
  assert.deepEqual(normalizeVoiceSettings(null), DEFAULT_VOICE_SETTINGS);
});

test('voicePercentToGain vai de 0 a 2', () => {
  assert.equal(voicePercentToGain(0), 0);
  assert.equal(voicePercentToGain(100), 1);
  assert.equal(voicePercentToGain(500), 2);
});
