import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { isPlayablePartyLink } from './playableLink.ts';

const YOUTUBE = 'dQw4w9WgXcQ';
const VIMEO = '123456789';

function vimeoPlaybackExists(): boolean {
  try {
    return readFileSync(new URL('../../components/PartyVimeoPlayer.tsx', import.meta.url), 'utf8').includes('vimeo');
  } catch {
    return false;
  }
}

const vimeoPlayback = vimeoPlaybackExists();

test('rejeita página que o player não abre', () => {
  for (const url of [
    'https://x.com/i/grok?conversation=5faf962c-3ce1-4f39-82a0-23d625d808aa',
    'https://example.com',
    'https://example.com/assistir',
    '',
    '   ',
    'javascript:alert(1)',
    'https://youtube.com/playlist?list=PL123',
    'https://vimeo.com/channels/staffpicks',
    'https://cdn.test/filme.mkv',
  ]) {
    assert.equal(isPlayablePartyLink(url), false, url || '(vazio)');
  }
});

test('aceita arquivo direto que o player já toca', () => {
  for (const url of [
    'https://cdn.test/filme.mp4',
    'https://cdn.test/filme.mp4?token=1',
    'http://cdn.test/filme.MP4',
    'https://cdn.test/filme.webm',
    'https://cdn.test/filme.m4v',
    'https://cdn.test/filme.mov',
    'https://cdn.test/filme.m3u8',
  ]) {
    assert.equal(isPlayablePartyLink(url), true, url);
  }
});

test('aceita YouTube que o app já trata', () => {
  for (const url of [
    `https://www.youtube.com/watch?v=${YOUTUBE}`,
    `https://youtu.be/${YOUTUBE}`,
    `https://www.youtube.com/live/${YOUTUBE}`,
  ]) {
    assert.equal(isPlayablePartyLink(url), true, url);
  }
});

test('aceita Vimeo só quando o player de Vimeo existe', () => {
  assert.equal(isPlayablePartyLink(`https://vimeo.com/${VIMEO}`), vimeoPlayback);
  assert.equal(isPlayablePartyLink(`https://player.vimeo.com/video/${VIMEO}`), vimeoPlayback);
});
