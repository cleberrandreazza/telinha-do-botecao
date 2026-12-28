import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  VIDEO_FIT_MODES,
  applyVideoObjectFit,
  nextVideoFitIndex,
  videoFitAt,
  videoFitIndexInEffect,
  videoFitLabel,
} from './videoFit.ts';

test('o enquadramento começa em Ajustar e segue Preencher, Esticar', () => {
  assert.deepEqual(VIDEO_FIT_MODES.map((mode) => mode.objectFit), ['contain', 'cover', 'fill']);
  assert.equal(videoFitAt(0).label, 'Ajustar');
  assert.equal(videoFitLabel(videoFitAt(0)), 'Enquadramento: Ajustar');
  assert.equal(videoFitAt(nextVideoFitIndex(0)).label, 'Preencher');
  assert.equal(videoFitAt(nextVideoFitIndex(1)).label, 'Esticar');
  assert.equal(videoFitAt(nextVideoFitIndex(2)).id, 'contain');
});

test('sem automático, o modo em vigor começa em Ajustar', () => {
  assert.equal(videoFitIndexInEffect(undefined, null), 0);
});

test('o automático vale antes do clique e acompanha mudanças dele', () => {
  assert.equal(videoFitAt(videoFitIndexInEffect('cover', null)).id, 'cover');
  assert.equal(videoFitAt(videoFitIndexInEffect('contain', null)).id, 'contain');
});

test('a escolha da pessoa passa por cima do automático', () => {
  assert.equal(videoFitAt(videoFitIndexInEffect('cover', 2)).id, 'fill');
  assert.equal(videoFitAt(videoFitIndexInEffect('contain', 0)).id, 'contain');
});

test('o primeiro clique avança a partir do modo automático em vigor', () => {
  const firstClick = nextVideoFitIndex(videoFitIndexInEffect('cover', null));
  assert.equal(videoFitAt(firstClick).id, 'fill');
  assert.equal(videoFitAt(nextVideoFitIndex(firstClick)).id, 'contain');
});

test('applyVideoObjectFit grava object-fit no elemento e tira as classes antigas', () => {
  const classes = new Set(['object-contain', 'vjs-tech']);
  const video = {
    classList: {
      remove: (...names: string[]) => {
        for (const name of names) classes.delete(name);
      },
    },
    style: { objectFit: '' },
  } as unknown as HTMLVideoElement;

  applyVideoObjectFit(video, 'cover');

  assert.equal(video.style.objectFit, 'cover');
  assert.equal(classes.has('object-contain'), false);
  assert.equal(classes.has('vjs-tech'), true);
});
