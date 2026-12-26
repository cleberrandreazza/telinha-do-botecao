import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveDeviceSupport } from './deviceSupport.ts';
import { SECTIONS, SETTING_ITEMS, forPlatform } from './settingsIndex.ts';

const PC = { screenShare: true, hasGetUserMedia: true, hasEnumerateDevices: true, hasSetSinkId: true, finePointer: true };
const ids = (support: ReturnType<typeof resolveDeviceSupport>) => forPlatform(SECTIONS, false, support).map((s) => s.id);
const anchors = (support: ReturnType<typeof resolveDeviceSupport>) => forPlatform(SETTING_ITEMS, false, support).map((s) => s.anchor);

test('PC: tudo disponivel, configuracoes iguais as de antes', () => {
  const support = resolveDeviceSupport(PC);
  assert.deepEqual(support, { screen: true, mic: true, camera: true, output: true, keyboard: true });
  assert.deepEqual(ids(support), forPlatform(SECTIONS, false).map((s) => s.id));
  assert.equal(anchors(support).length, forPlatform(SETTING_ITEMS, false).length);
});

test('celular em HTTPS: microfone e camera ficam, tela e atalho de teclado somem', () => {
  const support = resolveDeviceSupport({ ...PC, screenShare: false, hasSetSinkId: false, finePointer: false });
  assert.equal(support.mic, true);
  assert.equal(support.camera, true);
  assert.ok(!ids(support).includes('stream'));
  assert.ok(ids(support).includes('voice') && ids(support).includes('video'));
  assert.ok(!anchors(support).includes('ptt'));
  assert.ok(anchors(support).includes('mic-test'));
});

test('celular sem HTTPS: microfone e camera tambem somem, o volume de saida fica', () => {
  const support = resolveDeviceSupport({ screenShare: false, hasGetUserMedia: false, hasEnumerateDevices: false, hasSetSinkId: false, finePointer: false });
  assert.ok(!ids(support).includes('video'));
  assert.ok(ids(support).includes('voice'));
  assert.ok(!anchors(support).includes('mic-test'));
  assert.ok(anchors(support).includes('volumes'));
});
