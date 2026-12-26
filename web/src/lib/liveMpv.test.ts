import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  LIVE_MPV_KEY,
  liveMpvCanShow,
  liveMpvEnabled,
  liveMpvHasPicture,
  liveMpvSurface,
  type LiveMpvStatus,
} from './liveMpv.ts';

const storageWith = (value: string | null) => ({
  getItem: (key: string) => {
    assert.equal(key, LIVE_MPV_KEY);
    return value;
  },
});

const brokenStorage = {
  getItem: (): string | null => {
    throw new Error('armazenamento bloqueado');
  },
};

const status = (width: number, height: number): LiveMpvStatus => ({
  sharerId: 'p1',
  width,
  height,
  fps: 30,
  dropped: 0,
  queued: 0,
  bitrate: 0,
  hwdec: 'd3d11va',
});

test('a live no mpv liga por padrao no desktop, e so o off desliga', () => {
  assert.equal(liveMpvEnabled(true, storageWith(null)), true);
  assert.equal(liveMpvEnabled(true, storageWith('on')), true);
  assert.equal(liveMpvEnabled(true, storageWith('off')), false);
});

test('fora do desktop o recurso nunca liga, mesmo sem a chave', () => {
  assert.equal(liveMpvEnabled(false, storageWith(null)), false);
  assert.equal(liveMpvEnabled(false, storageWith('on')), false);
});

test('storage bloqueado mantem o padrao (ligado) em vez de quebrar a tela', () => {
  assert.equal(liveMpvEnabled(true, brokenStorage), true);
});

test('o mpv so mostra a live com uma vaga, sem zoom, sem pausa e fora do mini player', () => {
  const base = { enabled: true, compact: false, zoom: 1, paused: false, slots: 1 };
  assert.equal(liveMpvCanShow(base), true);
  assert.equal(liveMpvCanShow({ ...base, enabled: false }), false);
  assert.equal(liveMpvCanShow({ ...base, compact: true }), false);
  assert.equal(liveMpvCanShow({ ...base, zoom: 1.5 }), false);
  assert.equal(liveMpvCanShow({ ...base, paused: true }), false);
  assert.equal(liveMpvCanShow({ ...base, slots: 2 }), false);
});

test('o retangulo CSS vira pixels fisicos pela escala', () => {
  assert.deepEqual(
    liveMpvSurface({ x: 10, y: 20, width: 300, height: 200 }, 2),
    { x: 20, y: 40, width: 600, height: 400 },
  );
  assert.deepEqual(
    liveMpvSurface({ x: 10, y: 20, width: 300, height: 200 }, 1),
    { x: 10, y: 20, width: 300, height: 200 },
  );
});

test('so ha imagem quando largura e altura passam de zero', () => {
  assert.equal(liveMpvHasPicture(null), false);
  assert.equal(liveMpvHasPicture(undefined), false);
  assert.equal(liveMpvHasPicture(status(0, 0)), false);
  assert.equal(liveMpvHasPicture(status(1280, 0)), false);
  assert.equal(liveMpvHasPicture(status(0, 720)), false);
  assert.equal(liveMpvHasPicture(status(1280, 720)), true);
});
