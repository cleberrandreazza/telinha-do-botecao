import assert from 'node:assert/strict';
import { test } from 'node:test';
import { frameAckBytes, readRgbaFrame, streamConfigForShare, targetHeightForQuality } from './nativeCapture.ts';
import { HISTORY_LIMIT } from './diagnostics/types.ts';
import { acquireDiagnosticsRecording } from './diagnostics/recording.ts';
import {
  bindNativeRepeat,
  closeNativePipeline,
  noteDraw,
  noteRepeat,
  openNativePipeline,
  noteSentSample,
  patchNativePipeline,
  readNativePipeline,
  readNativePipelineDelta,
  readNativePipelineError,
  clearNativePipelineError,
  noteNativePipelineError,
  recordNativeCaptureStats,
  repeatHoldMs,
  repeatNativeFrame,
  type NativeCaptureRead,
} from './nativePipeline.ts';

test('o erro da pipeline nativa fica no relatório até a próxima tentativa', () => {
  clearNativePipelineError();
  assert.equal(readNativePipelineError(), null);
  noteNativePipelineError('wgc: monitor primário negado');
  assert.equal(readNativePipelineError(), 'wgc: monitor primário negado');
  openNativePipeline(1);
  assert.equal(readNativePipelineError(), 'wgc: monitor primário negado');
  closeNativePipeline(1);
  assert.equal(readNativePipelineError(), 'wgc: monitor primário negado');
  clearNativePipelineError();
  assert.equal(readNativePipelineError(), null);
});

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

function captureRead(partial: Partial<NativeCaptureRead> = {}): NativeCaptureRead {
  return {
    readAtMs: null,
    arrived: 0,
    droppedInflight: 0,
    droppedBudget: 0,
    droppedPool: 0,
    sent: 0,
    ackWaitMs: null,
    reopened: 0,
    ...partial,
  };
}

test('a série da sessão normaliza pelo horário da leitura no Rust', () => {
  assert.equal(readNativePipelineDelta(), null);
  const release = acquireDiagnosticsRecording();
  openNativePipeline(7);
  try {
  assert.deepEqual(readNativePipelineDelta(), []);
  recordNativeCaptureStats(captureRead({ readAtMs: 1_000, sent: 10, arrived: 12, ackWaitMs: 4 }));
  assert.equal(readNativePipeline()?.sentFps, null);
  assert.equal(readNativePipelineDelta()?.length, 1);
  assert.equal(readNativePipelineDelta()?.[0].readAtMs, 1_000);
  assert.equal(readNativePipelineDelta()?.[0].dtMs, null);
  assert.equal(readNativePipelineDelta()?.[0].perSecond.sent, null);
  assert.equal(readNativePipelineDelta()?.[0].ackWaitMs, 4);
  noteDraw(3);
  noteRepeat();
  noteRepeat();
  recordNativeCaptureStats(captureRead({ readAtMs: 2_500, sent: 40, arrived: 42, ackWaitMs: 9, reopened: 1 }));
  const point = readNativePipelineDelta()?.[1];
  assert.equal(point?.dtMs, 1_500);
  assert.equal(point?.perSecond.sent, 20);
  assert.equal(point?.perSecond.arrived, 20);
  assert.equal(point?.perSecond.reopened, 1 / 1.5);
  assert.equal(point?.perSecond.repeatedFrames, 2 / 1.5);
  assert.equal(point?.ackWaitMs, 9);
  assert.equal(point?.drawMs, 3);
  assert.equal(readNativePipeline()?.sentFps, 20);
  recordNativeCaptureStats(captureRead({ readAtMs: 2_600, sent: 41 }));
  assert.equal(readNativePipelineDelta()?.[2].dtMs, 100);
  assert.equal(readNativePipelineDelta()?.[2].perSecond.sent, null);
  assert.equal(readNativePipeline()?.sentFps, null);
  recordNativeCaptureStats(captureRead({ readAtMs: 4_000, sent: 1, arrived: 1 }));
  assert.equal(readNativePipelineDelta()?.[3].perSecond.sent, null);
  assert.equal(readNativePipeline()?.sent, 1);
  recordNativeCaptureStats(captureRead({ readAtMs: null, sent: 11 }));
  assert.equal(readNativePipelineDelta()?.[4].readAtMs, null);
  assert.equal(readNativePipelineDelta()?.[4].perSecond.sent, null);
  recordNativeCaptureStats(captureRead({ readAtMs: 5_000, sent: 21 }));
  assert.equal(readNativePipelineDelta()?.[5].perSecond.sent, 20);
  closeNativePipeline(1);
  assert.equal(readNativePipelineDelta()?.length, 6);
  for (let i = 0; i < HISTORY_LIMIT; i += 1) {
    recordNativeCaptureStats(captureRead({ readAtMs: 6_000 + i * 1_000, sent: 21 }));
  }
  assert.equal(readNativePipelineDelta()?.length, HISTORY_LIMIT);
  } finally {
    release();
    closeNativePipeline(7);
  }
  assert.equal(readNativePipelineDelta(), null);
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

test('a série da captura só é guardada com o diagnóstico aberto e some ao fechar', () => {
  openNativePipeline(42);
  try {
    recordNativeCaptureStats(captureRead({ readAtMs: 1_000, sent: 10, arrived: 12 }));
    recordNativeCaptureStats(captureRead({ readAtMs: 2_000, sent: 40, arrived: 42 }));
    assert.deepEqual(readNativePipelineDelta(), []);
    const release = acquireDiagnosticsRecording();
    recordNativeCaptureStats(captureRead({ readAtMs: 3_000, sent: 70, arrived: 72 }));
    assert.equal(readNativePipelineDelta()?.length, 1);
    assert.equal(readNativePipelineDelta()?.[0].perSecond.sent, 30);
    release();
    assert.deepEqual(readNativePipelineDelta(), []);
  } finally {
    closeNativePipeline(42);
  }
});
