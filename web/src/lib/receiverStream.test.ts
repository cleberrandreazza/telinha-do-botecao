import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assignElementStream, bindReceiverStream, playerStreamChoice, presentUnmutedVideo, rebindReceiverStream, receiverHasPicture, receiverTrackCanPlay, receiverTrackShouldBind, shouldWaitForUnmute } from './receiverStream.ts';

test('o player usa o stream original do ontrack, sem criar uma cópia', () => {
  const original = { id: 'stream-original' } as unknown as MediaStream;
  const video = { srcObject: null } as { srcObject: MediaProvider | null };

  bindReceiverStream(video, original);

  assert.equal(video.srcObject, original);
});

test('bind repetido não reinicia um stream que já está no elemento', () => {
  const original = { id: 'stream-original' } as unknown as MediaStream;
  const video = { srcObject: original } as { srcObject: MediaProvider | null };

  bindReceiverStream(video, original);

  assert.equal(video.srcObject, original);
});

test('o reparo não zera o stream original que já está no elemento', () => {
  const original = { id: 'stream-original' } as unknown as MediaStream;
  const video = { srcObject: original } as { srcObject: MediaProvider | null };
  const assignments: Array<MediaProvider | null> = [];
  Object.defineProperty(video, 'srcObject', {
    get: () => original,
    set: (value: MediaProvider | null) => assignments.push(value),
  });

  rebindReceiverStream(video, original);

  assert.deepEqual(assignments, []);
});

test('faixa que solta o mute entra de novo no elemento se a imagem ainda é zero', () => {
  const muted = { id: 'video', kind: 'video', readyState: 'live', muted: true } as MediaStreamTrack;
  const audible = { id: 'video', kind: 'video', readyState: 'live', muted: false } as MediaStreamTrack;
  const element = { srcObject: null, videoWidth: 0 };
  const created: string[] = [];
  const create = () => {
    created.push('novo');
    return { id: 'copy' } as MediaStream;
  };

  assert.equal(presentUnmutedVideo(element, { getTracks: () => [muted] }, create), false);
  assert.equal(presentUnmutedVideo(element, { getTracks: () => [audible] }, create), true);
  element.videoWidth = 1172;
  assert.equal(presentUnmutedVideo(element, { getTracks: () => [audible] }, create), false);
  assert.equal(created.length, 1);
});

test('áudio sozinho não fica no elemento quando o vídeo chega depois', () => {
  const audio = { id: 'audio' } as MediaStreamTrack;
  const videoTrack = { id: 'video' } as MediaStreamTrack;
  const element = { srcObject: null } as { srcObject: MediaProvider | null };
  const assigned = { ids: [] as string[] };
  const created: MediaStreamTrack[][] = [];
  const create = (tracks: MediaStreamTrack[]) => {
    created.push(tracks);
    return { id: `copy-${created.length}` } as MediaStream;
  };

  const audioOnly = { getTracks: () => [audio] };
  assert.equal(assignElementStream(element, audioOnly, assigned, create), true);
  const withVideo = { getTracks: () => [audio, videoTrack] };
  assert.equal(assignElementStream(element, withVideo, assigned, create), true);
  assert.equal(assignElementStream(element, withVideo, assigned, create), false);
  assert.equal(created.length, 2);
  assert.deepEqual(created[1].map((track) => track.id), ['audio', 'video']);
});

test('faixa muda entra no elemento na hora, sem esperar o unmute', () => {
  const muted = { readyState: 'live' as const, muted: true };
  assert.equal(shouldWaitForUnmute(muted, false), false);
  assert.equal(shouldWaitForUnmute({ readyState: 'live', muted: false }, false), false);
});

test('faixa muda entra no player e o quadro só conta depois do unmute', () => {
  assert.equal(receiverTrackShouldBind({ readyState: 'live' }), true);
  assert.equal(receiverTrackShouldBind({ readyState: 'ended' }), false);
  assert.equal(receiverTrackCanPlay({ readyState: 'live', muted: true }), false);
  assert.equal(receiverTrackCanPlay({ readyState: 'live', muted: false }), true);
  assert.equal(receiverTrackCanPlay({ readyState: 'ended', muted: false }), false);
});

test('no Chrome a faixa muda continua no stream do ontrack', () => {
  assert.equal(playerStreamChoice(false, true, false), 'event');
  assert.equal(playerStreamChoice(false, true, true), 'event');
  assert.equal(playerStreamChoice(false, false, true), 'local');
  assert.equal(playerStreamChoice(true, true, false), 'local');
});

test('loader só sai com quadro, readyState ou frame apresentado', () => {
  assert.equal(receiverHasPicture({ videoWidth: 0, readyState: 0 }), false);
  assert.equal(receiverHasPicture({ videoWidth: 1920, readyState: 0 }), true);
  assert.equal(receiverHasPicture({ videoWidth: 0, readyState: 2 }), true);
  assert.equal(receiverHasPicture({ videoWidth: 0, readyState: 0, framePresented: true }), true);
});
