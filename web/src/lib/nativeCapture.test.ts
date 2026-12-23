import assert from 'node:assert/strict';
import { test } from 'node:test';
import { captureQualityFromSettings, nativeTargetHeight, streamConfigForShare } from './nativeCapture.ts';
import { clearNativePipelineError, noteNativePipelineError, readNativePipelineError } from './nativePipeline.ts';
import { buildHostEnvelope } from './diagnostics/export.ts';

test('o erro da transmissão nativa fica no relatório até a próxima tentativa', () => {
  clearNativePipelineError();
  assert.equal(readNativePipelineError(), null);
  noteNativePipelineError('modo-compativel: NVENC e Media Foundation não abriram');
  assert.equal(readNativePipelineError(), 'modo-compativel: NVENC e Media Foundation não abriram');
  noteNativePipelineError('   ');
  assert.equal(readNativePipelineError(), 'modo-compativel: NVENC e Media Foundation não abriram');
  clearNativePipelineError();
  assert.equal(readNativePipelineError(), null);
});

test('a reserva pela captura do navegador usa o preset de vídeo e o áudio do sistema', () => {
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

test('a resolucao salva nas configuracoes chega ao Rust como altura', () => {
  assert.equal(nativeTargetHeight(captureQualityFromSettings('720p')), 720);
  assert.equal(nativeTargetHeight(captureQualityFromSettings('1080p')), 1080);
  assert.equal(nativeTargetHeight(captureQualityFromSettings('2160p')), 1080);
});

test('sem o Modo compatível, o relatório mantém os campos da captura em canvas como null', () => {
  const envelope = buildHostEnvelope({ sessionId: 's', connections: [], platform: 'desktop', appVersion: '0.0.0' });
  assert.equal(envelope.nativePipeline, null);
  assert.equal(envelope.nativePipelineDelta, null);
});

test('o relatório do host diz por onde a transmissão saiu e por quê', () => {
  const native = buildHostEnvelope({ sessionId: 's', connections: [], platform: 'desktop', appVersion: '0.0.0', shareMode: 'native' });
  assert.equal(native.shareMode, 'native');
  assert.equal(native.shareModeReason, null);
  const fallback = buildHostEnvelope({
    sessionId: 's',
    connections: [],
    platform: 'desktop',
    appVersion: '0.0.0',
    shareMode: 'browser-fallback',
    shareModeReason: 'modo-compativel: sem encoder H.264 de hardware',
  });
  assert.equal(fallback.shareMode, 'browser-fallback');
  assert.equal(fallback.shareModeReason, 'modo-compativel: sem encoder H.264 de hardware');
  assert.equal(buildHostEnvelope({ sessionId: 's', connections: [] }).shareMode, null);
});
