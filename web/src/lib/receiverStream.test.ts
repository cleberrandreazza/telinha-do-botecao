import assert from 'node:assert/strict';
import { test } from 'node:test';

class FakeMediaStream {
  readonly id = `fake-${Math.random()}`;
  private readonly tracks: MediaStreamTrack[];
  private readonly listeners = new Map<string, Set<EventListener>>();
  constructor(tracks: MediaStreamTrack[] = []) {
    this.tracks = tracks;
  }
  getVideoTracks() {
    return this.tracks.filter((track) => track.kind === 'video');
  }
  getAudioTracks() {
    return this.tracks.filter((track) => track.kind === 'audio');
  }
  getTracks() {
    return [...this.tracks];
  }
  addEventListener(type: string, listener: EventListener) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(listener);
  }
  removeEventListener(type: string, listener: EventListener) {
    this.listeners.get(type)?.delete(listener);
  }
}

if (typeof globalThis.MediaStream === 'undefined') {
  (globalThis as { MediaStream?: typeof MediaStream }).MediaStream =
    FakeMediaStream as unknown as typeof MediaStream;
}

import { assignElementStream, attachReceiverStreamTracks, bindReceiverStream, placeholderReceiverStreamForMount, playerStreamChoice, presentUnmutedVideo, rebindReceiverStream, receiverHasPicture, receiverLoadingComplete, receiverStreamHasLiveVideo, receiverTrackCanPlay, receiverTrackShouldBind, receiverVideoShouldShow, requestReceiverPlayback, shouldWaitForUnmute } from './receiverStream.ts';

test('bindReceiverStream liga o MediaStream completo no elemento', () => {
  const videoTrack = { id: 'video', kind: 'video', readyState: 'live' } as MediaStreamTrack;
  const audio = { id: 'audio', kind: 'audio', readyState: 'live' } as MediaStreamTrack;
  const original = new FakeMediaStream([audio, videoTrack]) as unknown as MediaStream;
  const video = { srcObject: null } as { srcObject: MediaProvider | null };

  bindReceiverStream(video, original);

  assert.equal(video.srcObject, original);
  assert.equal((video.srcObject as MediaStream).getAudioTracks().length, 1);
});

test('bind repetido não troca o srcObject que já é o stream alvo', () => {
  const videoTrack = { id: 'video', kind: 'video', readyState: 'live' } as MediaStreamTrack;
  const original = new FakeMediaStream([videoTrack]) as unknown as MediaStream;
  let playCalls = 0;
  const video = {
    srcObject: original,
    play: () => {
      playCalls += 1;
      return Promise.resolve();
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  bindReceiverStream(video, original);
  bindReceiverStream(video, original);

  assert.equal(video.srcObject, original);
  assert.ok(playCalls >= 2, 'play tem de rodar mesmo sem trocar srcObject');
});

test('addtrack no stream dispara play de novo', () => {
  const videoTrack = { id: 'video', kind: 'video', readyState: 'live' } as MediaStreamTrack;
  const stream = new FakeMediaStream([videoTrack]) as unknown as MediaStream;
  let playCalls = 0;
  const streamListeners = new Map<string, Set<EventListener>>();
  (stream as unknown as FakeMediaStream).addEventListener = (type: string, listener: EventListener) => {
    if (!streamListeners.has(type)) streamListeners.set(type, new Set());
    streamListeners.get(type)!.add(listener);
  };
  const video = {
    srcObject: null as MediaProvider | null,
    play: () => {
      playCalls += 1;
      return Promise.resolve();
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  bindReceiverStream(video, stream);
  assert.equal(playCalls, 1);
  for (const listener of streamListeners.get('addtrack') ?? []) {
    listener(new Event('addtrack'));
  }
  assert.equal(playCalls, 2);
});

test('receiverVideoShouldShow força opacidade com decode ou readyState', () => {
  assert.equal(receiverVideoShouldShow(0, 100, true), true);
  assert.equal(receiverVideoShouldShow(2, 0, true), true);
  assert.equal(receiverVideoShouldShow(0, 0, true), false);
  assert.equal(receiverVideoShouldShow(0, 0, false), true);
});

test('placeholderReceiverStreamForMount reusa o mesmo MediaStream vazio', () => {
  const a = placeholderReceiverStreamForMount();
  const b = placeholderReceiverStreamForMount();
  assert.equal(a, b);
  assert.equal(a.getTracks().length, 0);
});

test('requestReceiverPlayback chama play no elemento', () => {
  let called = false;
  requestReceiverPlayback({
    srcObject: null,
    play: () => {
      called = true;
      return Promise.resolve();
    },
  });
  assert.equal(called, true);
});

test('rebind coloca o stream completo no elemento', () => {
  const videoTrack = { id: 'video', kind: 'video', readyState: 'live' } as MediaStreamTrack;
  const original = new FakeMediaStream([videoTrack]) as unknown as MediaStream;
  const video = { srcObject: null } as { srcObject: MediaProvider | null };

  rebindReceiverStream(video, original);

  assert.equal(video.srcObject, original);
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

  assert.equal(presentUnmutedVideo(element, { getTracks: () => [muted] }, create), true);
  assert.equal(created.length, 1);
  element.videoWidth = 1172;
  assert.equal(presentUnmutedVideo(element, { getTracks: () => [audible] }, create), false);
});

test('attachReceiverStreamTracks religa o vídeo quando a faixa chega depois', () => {
  const audio = { id: 'audio' } as MediaStreamTrack;
  const videoTrack = { id: 'video', kind: 'video', readyState: 'live' } as MediaStreamTrack;
  const element = { srcObject: null, videoWidth: 0 };
  const assigned = { ids: [] as string[] };
  assert.equal(
    attachReceiverStreamTracks(element, { getTracks: () => [audio, videoTrack] }, assigned, (tracks) => {
      const copy = { id: 'copy', tracks } as unknown as MediaStream;
      return copy;
    }),
    true,
  );
  assert.ok(element.srcObject);
});

test('áudio sozinho não fica no elemento quando o vídeo chega depois', () => {
  const audio = { id: 'audio' } as MediaStreamTrack;
  const videoTrack = { id: 'video', kind: 'video', readyState: 'live' } as MediaStreamTrack;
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

test('a faixa com stream associado usa o event no navegador e a cópia local no Desktop', () => {
  assert.equal(playerStreamChoice(false, true, false), 'event');
  assert.equal(playerStreamChoice(false, true, true), 'event');
  // No Desktop (WebView2) o stream remoto do ontrack não pinta a live
  // recebida pelo relay: a cópia local com a faixa recebida é a que pinta.
  assert.equal(playerStreamChoice(true, true, false), 'local');
  assert.equal(playerStreamChoice(true, true, true), 'local');
  // Sem stream associado (loopback local do relay) só resta a cópia local.
  assert.equal(playerStreamChoice(false, false, true), 'local');
  assert.equal(playerStreamChoice(true, false, true), 'local');
});

test('unmute da track de vídeo dispara play de novo no elemento', () => {
  const unmuteListeners: EventListener[] = [];
  const videoTrack = {
    id: 'video',
    kind: 'video',
    readyState: 'live',
    muted: true,
    addEventListener: (type: string, listener: EventListener) => {
      if (type === 'unmute') unmuteListeners.push(listener);
    },
    removeEventListener: () => {},
  } as unknown as MediaStreamTrack;
  const stream = new FakeMediaStream([videoTrack]) as unknown as MediaStream;
  let playCalls = 0;
  const video = {
    srcObject: null as MediaProvider | null,
    play: () => {
      playCalls += 1;
      return Promise.resolve();
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  bindReceiverStream(video, stream);
  assert.equal(playCalls, 1);
  assert.equal(unmuteListeners.length, 1);
  for (const listener of unmuteListeners) listener(new Event('unmute'));
  assert.equal(playCalls, 2);
});

test('loader só sai com quadro, readyState ou frame apresentado', () => {
  assert.equal(receiverHasPicture({ videoWidth: 0, readyState: 0 }), false);
  assert.equal(receiverHasPicture({ videoWidth: 1920, readyState: 0 }), true);
  assert.equal(receiverHasPicture({ videoWidth: 0, readyState: 2 }), true);
  assert.equal(receiverHasPicture({ videoWidth: 0, readyState: 0, framePresented: true }), true);
});

test('receiverStreamHasLiveVideo exige faixa de vídeo live', () => {
  assert.equal(
    receiverStreamHasLiveVideo({
      getVideoTracks: () => [{ kind: 'video', readyState: 'live' } as MediaStreamTrack],
    }),
    true,
  );
  assert.equal(
    receiverStreamHasLiveVideo({
      getVideoTracks: () => [{ kind: 'video', readyState: 'ended' } as MediaStreamTrack],
    }),
    false,
  );
  assert.equal(receiverStreamHasLiveVideo({ getVideoTracks: () => [] }), false);
});

test('loader completo inclui faixa de vídeo live sem quadro no elemento', () => {
  const dead = {
    getVideoTracks: () => [{ kind: 'video', readyState: 'ended' as MediaStreamTrackState }],
  } as unknown as MediaStream;
  const live = {
    getVideoTracks: () => [{ kind: 'video', readyState: 'live' as MediaStreamTrackState }],
  } as unknown as MediaStream;
  assert.equal(receiverLoadingComplete({ videoWidth: 0, readyState: 0, srcObject: null }, dead), false);
  assert.equal(receiverLoadingComplete({ videoWidth: 0, readyState: 0, srcObject: null }, live), true);
  assert.equal(receiverLoadingComplete({ videoWidth: 640, readyState: 0, srcObject: null }, dead), true);
  assert.equal(
    receiverLoadingComplete(
      { videoWidth: 0, readyState: 0, srcObject: live as unknown as MediaProvider },
      dead,
    ),
    true,
  );
});
