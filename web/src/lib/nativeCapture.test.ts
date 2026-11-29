import assert from 'node:assert/strict';
import { test } from 'node:test';
import { frameAckBytes, readRgbaFrame, streamConfigForShare, targetHeightForQuality } from './nativeCapture.ts';
import {
  bindNativeRepeat,
  closeNativePipeline,
  openNativePipeline,
  noteSentSample,
  patchNativePipeline,
  readNativePipeline,
  repeatHoldMs,
  repeatNativeFrame,
} from './nativePipeline.ts';

test('fechar a sessão antiga não apaga a sessão nova', () => {
  openNativePipeline(11);
  patchNativePipeline({ sent: 9, arrived: 10 });
  let repeats = 0;
  bindNativeRepeat(() => { repeats += 1; });
  openNativePipeline(22);
  patchNativePipeline({ sent: 1 });
  closeNativePipeline(11);
  assert.equal(readNativePipeline()?.sent, 1);
  assert.equal(readNativePipeline()?.arrived, null);
  repeatNativeFrame();
  assert.equal(repeats, 1);
  closeNativePipeline(22);
  assert.equal(readNativePipeline(), null);
  repeatNativeFrame();
  assert.equal(repeats, 1);
});

test('a repetição espera o dobro do período, ou 250 ms sem espectador', () => {
  assert.equal(repeatHoldMs(0, 33), 250);
  assert.equal(repeatHoldMs(1, 33), 66);
  assert.equal(repeatHoldMs(2, 16), 32);
});

test('o FPS real é o delta de quadros enviados por segundo', () => {
  openNativePipeline(1);
  noteSentSample(10, 1_000);
  assert.equal(readNativePipeline()?.sent, 10);
  assert.equal(readNativePipeline()?.sentFps, null);
  noteSentSample(30, 2_000);
  assert.equal(readNativePipeline()?.sentFps, 20);
  noteSentSample(30, 3_000);
  assert.equal(readNativePipeline()?.sentFps, 0);
  noteSentSample(5, 4_000);
  assert.equal(readNativePipeline()?.sent, 5);
  assert.equal(readNativePipeline()?.sentFps, null);
  noteSentSample(25, 5_000);
  assert.equal(readNativePipeline()?.sentFps, 20);
  noteSentSample(40, 5_100);
  assert.equal(readNativePipeline()?.sentFps, null);
  closeNativePipeline(1);
  assert.equal(readNativePipeline(), null);
  openNativePipeline(2);
  assert.equal(readNativePipeline()?.sentFps, null);
  closeNativePipeline(2);
});

test('qualidade nativa não pede redução de altura', () => {
  assert.equal(targetHeightForQuality('native'), 0);
  assert.equal(targetHeightForQuality('1080'), 1080);
  assert.equal(targetHeightForQuality('720'), 720);
});

test('o quadro ao vivo traz largura, altura, sequência e os bytes BGRA sem folga', () => {
  const pixels = Uint8Array.of(9, 8, 7, 255, 1, 2, 3, 255, 4, 5, 6, 255, 7, 8, 9, 255);
  const bytes = new Uint8Array(12 + pixels.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 2, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, 7, true);
  bytes.set(pixels, 12);
  const frame = readRgbaFrame(bytes);
  assert.equal(frame?.width, 2);
  assert.equal(frame?.height, 2);
  assert.equal(frame?.sequence, 7);
  assert.deepEqual(Array.from(frame?.pixels ?? []), Array.from(pixels));
  assert.equal(readRgbaFrame(bytes.subarray(0, 10)), null);
  assert.equal(readRgbaFrame(bytes.subarray(0, 12 + pixels.length - 1)), null);
  assert.deepEqual(Array.from(frameAckBytes(7)), [7, 0, 0, 0]);
  assert.deepEqual(Array.from(frameAckBytes(0x01020304)), [0x04, 0x03, 0x02, 0x01]);
});

test('a captura nativa entra no preset de vídeo e no áudio do sistema', () => {
  assert.deepEqual(streamConfigForShare({
    sourceId: '1',
    kind: 'window',
    quality: '1080',
    fps: 60,
    captureAudio: true,
  }), {
    resolution: '1080',
    frameRate: 60,
    audio: true,
    audioMode: 'system',
  });
});
