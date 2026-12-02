import assert from 'node:assert/strict';
import { test } from 'node:test';

class FakeMediaStream {
  readonly id: string;
  private tracks: MediaStreamTrack[];
  constructor(tracks: MediaStreamTrack[] = []) {
    this.id = `fake-${Math.random()}`;
    this.tracks = [...tracks];
  }
  getTracks() {
    return [...this.tracks];
  }
}

if (typeof globalThis.MediaStream === 'undefined') {
  (globalThis as { MediaStream?: typeof MediaStream }).MediaStream =
    FakeMediaStream as unknown as typeof MediaStream;
}

import {
  receiverPlaybackTrackSignature,
  receiverStreamTrackSignature,
  syncCanonicalReceiverStream,
} from './receiverPlaybackCache.ts';

function track(id: string, kind: 'audio' | 'video' = 'audio'): MediaStreamTrack {
  return { id, kind, readyState: 'live' } as MediaStreamTrack;
}

test('receiverStreamTrackSignature inclui id, kind e readyState', () => {
  const sig = receiverPlaybackTrackSignature([track('b'), track('a')]);
  assert.equal(sig, 'a\taudio\tlive\nb\taudio\tlive');
  assert.equal(
    receiverStreamTrackSignature({ getTracks: () => [track('v', 'video')] }),
    'v\tvideo\tlive',
  );
});

test('syncCanonicalReceiverStream mantém a mesma instância sem mudança de faixas', () => {
  const audio = track('audio');
  const first = syncCanonicalReceiverStream(undefined, [audio]);
  assert.equal(first.instanceReplaced, true);
  const second = syncCanonicalReceiverStream(first.stream, [audio]);
  assert.equal(second.stream, first.stream);
  assert.equal(second.instanceReplaced, false);
  const third = syncCanonicalReceiverStream(second.stream, [audio]);
  assert.equal(third.stream, first.stream);
  assert.equal(third.instanceReplaced, false);
});

test('áudio antes do vídeo cria nova instância de MediaStream', () => {
  const audio = track('audio', 'audio');
  const video = track('video', 'video');
  const step1 = syncCanonicalReceiverStream(undefined, [audio]);
  const ref = step1.stream;
  const step2 = syncCanonicalReceiverStream(ref, [audio, video]);
  assert.ok(step2.stream !== ref);
  assert.equal(step2.instanceReplaced, true);
  assert.equal(receiverStreamTrackSignature(step2.stream), receiverPlaybackTrackSignature([audio, video]));
  assert.equal(step2.stream.getTracks().length, 2);
});

test('vídeo antes do áudio cria nova instância quando o áudio chega', () => {
  const video = track('video', 'video');
  const audio = track('audio', 'audio');
  const step1 = syncCanonicalReceiverStream(undefined, [video]);
  const ref = step1.stream;
  const step2 = syncCanonicalReceiverStream(ref, [video, audio]);
  assert.ok(step2.stream !== ref);
  assert.equal(step2.instanceReplaced, true);
  assert.equal(receiverStreamTrackSignature(step2.stream), receiverPlaybackTrackSignature([audio, video]));
});

test('mudança só de readyState gera nova instância', () => {
  const live = track('video', 'video');
  const ended = { ...live, readyState: 'ended' as MediaStreamTrackState } as MediaStreamTrack;
  const step1 = syncCanonicalReceiverStream(undefined, [live]);
  const step2 = syncCanonicalReceiverStream(step1.stream, [ended]);
  assert.ok(step2.stream !== step1.stream);
  assert.equal(step2.instanceReplaced, true);
});