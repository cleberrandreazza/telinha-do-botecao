import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dockBadges } from './dockBadges.ts';

const quiet = { isSharing: false, camOn: false, micMuted: false, audioMuted: false };

test('sem nada ativo a foto fica sem selos', () => {
  assert.deepEqual(dockBadges(quiet), { top: null, bottom: null, label: 'Abrir controles' });
});

test('cada estado sozinho tem o proprio selo', () => {
  assert.equal(dockBadges({ ...quiet, isSharing: true }).top, 'sharing');
  assert.equal(dockBadges({ ...quiet, camOn: true }).top, 'camera');
  assert.equal(dockBadges({ ...quiet, micMuted: true }).bottom, 'mic');
  assert.equal(dockBadges({ ...quiet, audioMuted: true }).bottom, 'audio');
});

test('com tudo ativo ficam dois selos e a dica diz o resto', () => {
  assert.deepEqual(dockBadges({ isSharing: true, camOn: true, micMuted: true, audioMuted: true }), {
    top: 'sharing',
    bottom: 'audio',
    label: 'Abrir controles · transmitindo, câmera ligada, microfone mudo, áudio da sala mudo',
  });
});
