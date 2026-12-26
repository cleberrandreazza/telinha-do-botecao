import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyLiveMpvStats, LIVE_MPV_STATS_MAX_AGE_MS, noteLiveMpvStatus } from './liveMpvStats.ts';
import { ConnectionMonitor } from './diagnostics/monitor.ts';
import type { LiveMpvStatus } from './liveMpv.ts';
import type { MetricSample, PlaybackSample } from './diagnostics/types.ts';

const mpv = (width: number, height: number, fps = 30, dropped = 4): LiveMpvStatus => ({
  sharerId: 'p1', width, height, fps, bitrate: 9_000_000, dropped, queued: 0, hwdec: 'd3d11va',
});

function sample(role: 'receiver' | 'sender' = 'receiver', api: 'none' | 'rvfc' = 'rvfc'): MetricSample {
  return {
    role,
    inbound: {
      frameWidth: 64, frameHeight: 64, reportedFps: 15, receivedFps: 15, decodedFps: 15,
      framesDropped: 0, droppedFps: 0, bitrate: 120, bytesReceived: 900, packetsLost: 2,
      lossPct: 0.5, jitterMs: 3, rttMs: null,
    },
    playback: { api, presentedFps: 15 },
  } as unknown as MetricSample;
}

test('sem status ou com status antigo devolve a mesma referencia', () => {
  const s = sample();
  assert.equal(applyLiveMpvStats('p1', s, 0), s);
  noteLiveMpvStatus('p1', mpv(1280, 720), 1_000);
  assert.equal(applyLiveMpvStats('p1', s, 1_000 + LIVE_MPV_STATS_MAX_AGE_MS + 1), s);
});

test('status sem imagem, ou apagado, tambem devolve a mesma referencia', () => {
  const s = sample();
  noteLiveMpvStatus('p2', mpv(0, 0), 1_000);
  assert.equal(applyLiveMpvStats('p2', s, 1_000), s);
  noteLiveMpvStatus('p2', mpv(1280, 720), 1_000);
  noteLiveMpvStatus('p2', null, 1_100);
  assert.equal(applyLiveMpvStats('p2', s, 1_100), s);
});

test('com status recente, quadro, fps e descartes vem do mpv', () => {
  const s = sample();
  noteLiveMpvStatus('p3', mpv(1280, 720, 30, 4), 1_000);
  const out = applyLiveMpvStats('p3', s, 1_500);
  assert.ok(out !== s);
  assert.equal(out.inbound?.frameWidth, 1280);
  assert.equal(out.inbound?.frameHeight, 720);
  assert.equal(out.inbound?.decodedFps, 30);
  assert.equal(out.inbound?.reportedFps, 30);
  assert.equal(out.inbound?.receivedFps, 30);
  assert.equal(out.inbound?.framesDropped, 4);
  assert.equal(out.playback?.presentedFps, 30);
});

test('bytes, perda, jitter e RTT continuam os do elo local; bitrate vem do mpv', () => {
  const s = sample();
  noteLiveMpvStatus('p4', mpv(1280, 720), 1_000);
  const out = applyLiveMpvStats('p4', s, 1_000);
  assert.equal(out.inbound?.bytesReceived, 900);
  assert.equal(out.inbound?.packetsLost, 2);
  assert.equal(out.inbound?.lossPct, 0.5);
  assert.equal(out.inbound?.jitterMs, 3);
  assert.equal(out.inbound?.bitrate, 9_000_000);
});

test('sem API de apresentacao o presentedFps continua null; fps zero nao vira numero', () => {
  noteLiveMpvStatus('p5', mpv(1280, 720), 1_000);
  const none = sample('receiver', 'none');
  assert.equal(applyLiveMpvStats('p5', none, 1_000).playback?.presentedFps, 15);
  noteLiveMpvStatus('p6', mpv(1280, 720, 0), 1_000);
  assert.equal(applyLiveMpvStats('p6', sample(), 1_000).inbound?.decodedFps, null);
});

test('o emissor nunca recebe os numeros do mpv', () => {
  const s = sample('sender');
  noteLiveMpvStatus('p7', mpv(1280, 720), 1_000);
  assert.equal(applyLiveMpvStats('p7', s, 1_000), s);
});

test('elo local (null) usa o status mais novo do mpv', () => {
  noteLiveMpvStatus('velha', mpv(1280, 720), 50_000);
  noteLiveMpvStatus('nova', mpv(1920, 1080, 60), 50_500);
  assert.equal(applyLiveMpvStats(null, sample(), 50_600).inbound?.frameWidth, 1920);
  noteLiveMpvStatus('velha', null, 50_700);
  noteLiveMpvStatus('nova', null, 50_700);
  const s = sample();
  assert.equal(applyLiveMpvStats(null, s, 50_800), s);
});

test('leitura do <video> depois da amostra não apaga o fps do mpv', async () => {
  const id = 'p-monitor';
  noteLiveMpvStatus(id, mpv(1920, 810, 60), 1_000);
  const monitor = new ConnectionMonitor({
    pc: {
      connectionState: 'connected',
      iceConnectionState: 'connected',
      getStats: async () => new Map([['in', { id: 'in', type: 'inbound-rtp', kind: 'video', timestamp: 1_000, framesPerSecond: 15 }]]),
    },
    role: 'receiver',
    sessionId: 's',
    now: () => 1_000,
    getContext: () => ({ viewerCount: null, configuredFps: null, streamConfig: null, adaptiveState: null }),
    adjustSample: (sample) => applyLiveMpvStats(id, sample, 1_000),
  });
  await monitor.tick();
  monitor.pushPlayback({ timestamp: 1_000, api: 'rvfc', presentedFps: 12, droppedFps: 4 } as PlaybackSample);
  const playback = monitor.getSnapshot()?.sample.playback;
  assert.equal(playback?.presentedFps, 60);
  assert.equal(playback?.droppedFps, null);
  monitor.stop();
});
