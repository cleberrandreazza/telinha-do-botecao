import assert from 'node:assert/strict';
import { test } from 'node:test';
import { playbackNotPresented, playbackPresented, playbackRepair } from './playbackStall.ts';

const stuck = {
  connectionState: 'connected',
  decodedFps: 30,
  presentedFps: 0,
  currentTime: 0,
  previousCurrentTime: 0,
  readyState: 0,
  videoWidth: 0,
  paused: false,
};

test('conectado e decodificando sem apresentar pede reparo', () => {
  assert.equal(playbackNotPresented(stuck), true);
  assert.equal(playbackRepair(0), 'rebind');
  assert.equal(playbackRepair(1), 'rebind');
  assert.equal(playbackRepair(2), 'warn');
});

test('faixa ao vivo sem quadro decodificado ainda não pede reparo', () => {
  assert.equal(playbackNotPresented({ ...stuck, decodedFps: 0, presentedFps: null, connectionState: null, liveVideo: true }), false);
});

test('reprodução normal e pausa não disparam o reparo', () => {
  assert.equal(playbackNotPresented({ ...stuck, presentedFps: 30, readyState: 4, videoWidth: 1920, currentTime: 1.2, previousCurrentTime: 1.1 }), false);
  assert.equal(playbackNotPresented({ ...stuck, paused: true }), false);
  assert.equal(playbackNotPresented({ ...stuck, decodedFps: 0 }), false);
  assert.equal(playbackNotPresented({ ...stuck, connectionState: 'disconnected' }), false);
});

test('o loader só sai quando o elemento apresenta quadro', () => {
  const base = {
    connectionState: 'connected' as const,
    decodedFps: 30,
    presentedFps: null,
    currentTime: 1,
    previousCurrentTime: 1,
    readyState: 0,
    videoWidth: 0,
    paused: false,
  };
  assert.equal(playbackPresented(base), false);
  assert.equal(playbackPresented({ ...base, readyState: 4, videoWidth: 1920 }), false);
  assert.equal(playbackPresented({ ...base, readyState: 4, videoWidth: 1920, currentTime: 1.2, previousCurrentTime: 1 }), true);
});
