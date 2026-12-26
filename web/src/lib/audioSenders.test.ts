import assert from 'node:assert/strict';
import { test } from 'node:test';
import { audioSendersOf, reserveAudioSender, type AudioTransceiverHost } from './audioSenders.ts';
import { replaceTrackOnSenders } from './sourceSwitch.ts';

function fakeTrack(kind: string): MediaStreamTrack {
  return { kind } as MediaStreamTrack;
}

function fakePc(initial: { kind: string; track: MediaStreamTrack | null }[]) {
  const list: RTCRtpTransceiver[] = [];
  const calls: RTCRtpTransceiverInit[] = [];
  const add = (kind: string, track: MediaStreamTrack | null) => {
    const sender = {
      track,
      async replaceTrack(next: MediaStreamTrack | null) {
        sender.track = next;
      },
    };
    const item = { sender, receiver: { track: fakeTrack(kind) } } as unknown as RTCRtpTransceiver;
    list.push(item);
    return item;
  };
  for (const item of initial) add(item.kind, item.track);
  const pc = {
    getTransceivers: () => list,
    addTransceiver: (kind: string, init: RTCRtpTransceiverInit) => {
      calls.push(init);
      return add(kind, null);
    },
  } as unknown as AudioTransceiverHost;
  return { pc, calls };
}

test('live iniciada sem audio recebe o som da fonte nova', async () => {
  const { pc, calls } = fakePc([{ kind: 'video', track: fakeTrack('video') }]);
  const stream = {} as MediaStream;
  reserveAudioSender(pc, stream);
  assert.deepEqual(calls, [{ direction: 'sendrecv', streams: [stream] }]);

  const audio = fakeTrack('audio');
  const report = await replaceTrackOnSenders(audioSendersOf(pc), audio);
  assert.equal(report.replaced, 1);
  assert.equal(audioSendersOf(pc)[0].track, audio);
});

test('som volta depois de passar por uma fonte sem audio', async () => {
  const { pc } = fakePc([{ kind: 'audio', track: fakeTrack('audio') }]);
  await replaceTrackOnSenders(audioSendersOf(pc), null);
  const audio = fakeTrack('audio');
  const report = await replaceTrackOnSenders(audioSendersOf(pc), audio);
  assert.equal(report.replaced, 1);
  assert.equal(audioSendersOf(pc)[0].track, audio);
});

test('fonte com audio nao ganha um segundo canal', () => {
  const { pc, calls } = fakePc([{ kind: 'audio', track: fakeTrack('audio') }]);
  reserveAudioSender(pc, {} as MediaStream);
  assert.equal(calls.length, 0);
  assert.equal(audioSendersOf(pc).length, 1);
});
