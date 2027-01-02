import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findSystemAudioDeviceId, systemAudioConstraints } from './linuxSystemAudio.ts';

test('acha o dispositivo do som do PC pelo rótulo, só entre entradas de áudio', () => {
  const devices = [
    { kind: 'audioinput', label: 'Microfone USB', deviceId: 'mic' },
    { kind: 'videoinput', label: 'Telinha - som do PC', deviceId: 'cam' },
    { kind: 'audioinput', label: 'Telinha - som do PC', deviceId: 'som' },
  ];
  assert.equal(findSystemAudioDeviceId(devices), 'som');
});

test('sem o dispositivo (ou sem rótulo por falta de permissão) não escolhe nada', () => {
  assert.equal(findSystemAudioDeviceId([{ kind: 'audioinput', label: '', deviceId: 'x' }]), null);
  assert.equal(findSystemAudioDeviceId([]), null);
});

test('restrições: sem filtros de voz, estéreo em 48 kHz, no dispositivo exato', () => {
  assert.deepEqual(systemAudioConstraints('som'), {
    deviceId: { exact: 'som' },
    channelCount: 2,
    sampleRate: 48000,
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
  });
});
