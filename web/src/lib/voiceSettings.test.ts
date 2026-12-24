import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_PTT_KEYBIND,
  DEFAULT_VOICE_SETTINGS,
  mediaConstraintsForProfile,
  applyCamAdjust,
  camSendPolicy,
  restoredCamAdjust,
  withCamAdjust,
  withCamera,
  readCamCapabilities,
  videoConstraintsForDevice,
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

test('câmera: padrão, normalização e restrições de resolução e quadros', () => {
  const d = normalizeVoiceSettings({});
  assert.equal(d.camResolution, '360p');
  assert.equal(d.camFps, 30);
  assert.equal(d.camMirror, true);
  assert.deepEqual(d.camAdjust, {});

  const bad = normalizeVoiceSettings({ camResolution: '4k' as never, camFps: 60 as never, camAdjust: { zoom: Number.NaN, brightness: 5, autoFocus: 'x' } as never });
  assert.equal(bad.camResolution, '360p');
  assert.equal(bad.camFps, 30);
  assert.deepEqual(bad.camAdjust, { brightness: 5 });

  const c = videoConstraintsForDevice('abc', { camResolution: '1080p', camFps: 15 });
  assert.deepEqual(c.width, { ideal: 1920 });
  assert.deepEqual(c.height, { ideal: 1080 });
  assert.deepEqual(c.frameRate, { ideal: 15, max: 15 });
  assert.deepEqual(c.deviceId, { exact: 'abc' });
});

test('câmera: só expõe e aplica o que a câmera suporta', async () => {
  const applied: unknown[] = [];
  const track = {
    getCapabilities: () => ({ brightness: { min: 0, max: 255, step: 1 }, zoom: { min: 1, max: 3, step: 0.1 }, focusMode: ['continuous', 'manual'] }),
    applyConstraints: async (c: unknown) => { applied.push(c); },
  } as unknown as MediaStreamTrack;
  const caps = readCamCapabilities(track);
  assert.ok(caps.brightness && caps.zoom && caps.focus);
  assert.equal(caps.contrast, undefined);
  await applyCamAdjust(track, { brightness: 999, contrast: 10, zoom: 2, autoFocus: false });
  assert.deepEqual(applied, [
    { advanced: [{ brightness: 255 }] },
    { advanced: [{ zoom: 2 }] },
    { advanced: [{ focusMode: 'manual' }] },
  ]);
  assert.deepEqual(readCamCapabilities(null), {});
});

test('atalho do PTT: padrão F8 e volta ao padrão quando vazio', () => {
  assert.equal(DEFAULT_PTT_KEYBIND, 'F8');
  assert.equal(DEFAULT_VOICE_SETTINGS.pttKeybind, 'F8');
  assert.equal(normalizeVoiceSettings({ pttKeybind: '' }).pttKeybind, 'F8');
  assert.equal(normalizeVoiceSettings({ pttKeybind: 'KeyV' }).pttKeybind, 'KeyV');
});

test('perfil padrão (Isolamento de voz) pede ganho automático: sem ele a voz sai baixa e o gate corta', () => {
  const c = mediaConstraintsForProfile(DEFAULT_VOICE_SETTINGS, 'default');
  assert.equal(c.autoGainControl, true);
  assert.equal(c.noiseSuppression, true);
  assert.equal(c.echoCancellation, true);
  // Estúdio continua sem nenhum processamento.
  assert.equal(mediaConstraintsForProfile({ ...DEFAULT_VOICE_SETTINGS, inputProfile: 'studio' }, 'default').autoGainControl, false);
});

test('câmera: o envio à sala acompanha a resolução escolhida', () => {
  assert.equal(camSendPolicy('360p').maxBitrate, 500_000);
  assert.ok(camSendPolicy('720p').maxBitrate > camSendPolicy('360p').maxBitrate);
  assert.ok(camSendPolicy('1080p').maxBitrate > camSendPolicy('720p').maxBitrate);
  assert.equal(camSendPolicy('1080p').degradationPreference, 'maintain-resolution');
});

test('câmera: restaurar volta aos valores de antes do primeiro ajuste', () => {
  let s = withCamAdjust(DEFAULT_VOICE_SETTINGS, { brightness: 200 }, { brightness: 120 });
  s = withCamAdjust(s, { brightness: 230 }, { brightness: 200 });
  s = withCamAdjust(s, { autoFocus: false }, { autoFocus: true });
  assert.deepEqual(s.camAdjust, { brightness: 230, autoFocus: false });
  assert.deepEqual(restoredCamAdjust(s, {}), { brightness: 120, autoFocus: true });
  const old = normalizeVoiceSettings({ camAdjust: { brightness: 200, zoom: 3 } });
  assert.deepEqual(restoredCamAdjust(old, { brightness: { min: 0, max: 255, step: 1 }, zoom: { min: 1, max: 5, step: 1 } }), { brightness: 128, zoom: 1 });
});

test('câmera: trocar de câmera descarta os ajustes da anterior', () => {
  const s = withCamAdjust(DEFAULT_VOICE_SETTINGS, { brightness: 200 }, { brightness: 120 });
  assert.equal(withCamera(s, s.videoDeviceId), s);
  assert.deepEqual(withCamera(s, 'outra').camAdjust, {});
  assert.deepEqual(withCamera(s, 'outra').camOriginal, {});
});
