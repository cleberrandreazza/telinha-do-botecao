import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  clampPipPosition,
  defaultPipPosition,
  documentPictureInPicture,
  initialPipGain,
  livePipSize,
  PIP_MIN_VISIBLE,
  pipOutputGain,
} from './livePip.ts';

test('volume do PiP é um só: mudo zera e o slider lembra o nível', () => {
  assert.equal(pipOutputGain(0.8, false), 0.8);
  assert.equal(pipOutputGain(0.8, true), 0);
  assert.equal(pipOutputGain(9, false), 2);
  assert.equal(pipOutputGain(Number.NaN, false), 0);
});

test('volume inicial do PiP é a média das lives abertas', () => {
  assert.equal(initialPipGain([]), 0.5);
  assert.equal(initialPipGain([0.5, 1.5]), 1);
  assert.equal(initialPipGain([Number.NaN, 0.4]), 0.4);
});

test('a janela do PiP cabe na tela e a grade larga fica mais larga', () => {
  const one = livePipSize(1, 1400);
  const four = livePipSize(4, 1400);
  const nine = livePipSize(9, 1400);
  assert.ok(four.width > one.width);
  assert.ok(nine.height > one.height);
  const narrow = livePipSize(4, 320);
  assert.ok(narrow.width <= 320 - 32);
  assert.ok(narrow.width >= 240);
});

test('arrastar o mini player para qualquer canto e continua alcançável', () => {
  const frame = { width: 400, height: 300 };
  const viewport = { width: 800, height: 600 };
  const parked = clampPipPosition({ x: 120, y: 80 }, frame, viewport);
  assert.deepEqual(parked, { x: 120, y: 80 });

  const off = clampPipPosition({ x: -4000, y: -80 }, frame, viewport);
  assert.equal(off.x, PIP_MIN_VISIBLE - frame.width);
  assert.equal(off.y, 0);

  const far = clampPipPosition({ x: 9000, y: 9000 }, frame, viewport);
  assert.equal(far.x, viewport.width - PIP_MIN_VISIBLE);
  assert.equal(far.y, viewport.height - PIP_MIN_VISIBLE);

  const start = defaultPipPosition(frame, viewport);
  assert.equal(start.x, viewport.width - frame.width - 16);
  assert.equal(start.y, viewport.height - frame.height - 68, 'acima do icone do chat');
  const beside = defaultPipPosition(frame, { width: 1400, height: 900 }, 340);
  assert.ok(beside.x + frame.width < 1400 - 340 - 12, 'a esquerda do chat aberto');
});

test('sem a API de Document PiP o detector não inventa uma', () => {
  assert.equal(documentPictureInPicture({}), null);
  assert.equal(documentPictureInPicture({ documentPictureInPicture: undefined }), null);
});
