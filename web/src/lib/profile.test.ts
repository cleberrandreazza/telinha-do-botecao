import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isLocalAvatarDataUrl, peerAvatarSrc } from './profile.ts';

test('peerAvatarSrc aceita Discord e data URL local', () => {
  const discord = 'https://cdn.discordapp.com/avatars/1/ab.png?size=64';
  assert.equal(peerAvatarSrc(discord), discord);
  const jpeg = 'data:image/jpeg;base64,QUJD';
  assert.equal(peerAvatarSrc(jpeg), jpeg);
  const webp = 'data:image/webp;base64,QUJD';
  assert.equal(peerAvatarSrc(webp), webp);
  assert.equal(peerAvatarSrc('https://example.com/a.png'), undefined);
  assert.equal(isLocalAvatarDataUrl('data:image/png;base64,x'), false);
});