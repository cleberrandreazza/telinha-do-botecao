import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  classifyHost,
  describeHlsFailure,
  filePlaybackError,
  hlsRecovery,
  mediaBuffered,
  isConsciousLocalUrl,
  isHlsUrl,
  planStreamOpen,
  vetPlaybackUrl,
} from './playbackSource.ts';

test('classifica metadata, link-local, rede privada e IP público', () => {
  assert.equal(classifyHost('169.254.169.254'), 'forbidden');
  assert.equal(classifyHost('169.254.1.1'), 'forbidden');
  assert.equal(classifyHost('100.64.1.1'), 'forbidden');
  assert.equal(classifyHost('100.100.100.200'), 'forbidden');
  assert.equal(classifyHost('metadata.google.internal'), 'forbidden');
  assert.equal(classifyHost('fe80::1'), 'forbidden');
  assert.equal(classifyHost('127.0.0.1'), 'local');
  assert.equal(classifyHost('192.168.0.5'), 'local');
  assert.equal(classifyHost('10.1.2.3'), 'local');
  assert.equal(classifyHost('::1'), 'local');
  assert.equal(classifyHost('8.8.8.8'), 'public');
  assert.equal(classifyHost('cdn.example'), 'name');
  assert.equal(vetPlaybackUrl('https://user:secret@cdn.example/a.mp4', true).ok, false);
  assert.equal(vetPlaybackUrl('http://192.168.0.5/a.mp4', false).ok, false);
  assert.equal(vetPlaybackUrl('http://192.168.0.5/a.mp4', true).ok, true);
  assert.equal(isConsciousLocalUrl('http://192.168.0.5/a.mp4'), true);
  assert.equal(isConsciousLocalUrl('https://cdn.example/a.mp4'), false);
});

test('HLS não usa o gateway e MP4 no desktop usa', () => {
  const hls = 'https://cdn.example/master.m3u8?token=1';
  assert.equal(isHlsUrl(hls), true);
  assert.equal(isHlsUrl('https://cdn.example/play?src=master.m3u8'), true);
  assert.equal(isHlsUrl('https://cdn.example/filme.mp4'), false);
  assert.deepEqual(planStreamOpen(hls, true, false), { action: 'direct', src: hls });
  assert.deepEqual(planStreamOpen('https://cdn.example/filme.webm', true, false), { action: 'gateway', allowLocal: false });
  assert.deepEqual(planStreamOpen('https://cdn.example/filme.mp4', false, false), { action: 'direct', src: 'https://cdn.example/filme.mp4' });
  assert.equal(planStreamOpen('http://127.0.0.1/filme.mp4', true, false).action, 'error');
  assert.equal(planStreamOpen('http://192.168.0.5/filme.mp4', true, true).action, 'gateway');
  assert.equal(planStreamOpen('http://169.254.169.254/latest', true, true).action, 'error');
});

test('erro de HLS distingue CORS, rede e codec, e só tenta recuperar uma vez', () => {
  assert.ok(/CORS/.test(describeHlsFailure('network', 0)));
  assert.ok(/rede/.test(describeHlsFailure('network', 502)));
  assert.ok(/codec/.test(describeHlsFailure('media')));
  assert.equal(hlsRecovery('network', 0), 'retry-network');
  assert.equal(hlsRecovery('media', 0), 'retry-media');
  assert.equal(hlsRecovery('network', 1), 'stop');
  assert.equal(hlsRecovery('mux', 0), 'stop');
  assert.ok(/MP4/.test(filePlaybackError(4)));
  assert.ok(/rede/.test(filePlaybackError(2)));
});

test('o play espera alguns segundos contínuos à frente', () => {
  const buffered = { length: 1, start: () => 0, end: () => 0.4 };
  const thin = { duration: 3600, currentTime: 0, readyState: 2, buffered };
  assert.equal(mediaBuffered(thin), false);
  const ready = { ...thin, buffered: { length: 1, start: () => 0, end: () => 3 } };
  assert.equal(mediaBuffered(ready), true);
  const staleReadyState = {
    duration: 3600,
    currentTime: 120,
    readyState: 4,
    buffered: { length: 1, start: () => 0, end: () => 30 },
  };
  assert.equal(mediaBuffered(staleReadyState), false);
  const noRangesButDecoded = {
    duration: 3600,
    currentTime: 120,
    readyState: 4,
    buffered: { length: 0, start: () => 0, end: () => 0 },
  };
  assert.equal(mediaBuffered(noRangesButDecoded), true);
  const tail = { duration: 10, currentTime: 9.7, readyState: 2, buffered: { length: 1, start: () => 0, end: () => 10 } };
  assert.equal(mediaBuffered(tail), true);
});
