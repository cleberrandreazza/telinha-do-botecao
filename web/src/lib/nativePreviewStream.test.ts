import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startNativePreview } from './nativePreviewStream.ts';

const flush = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

function setup(open: () => Promise<string>) {
  const calls: Array<{ command: string; id: unknown }> = [];
  const peers: any[] = [];
  const streams: unknown[] = [];
  let next = 0;
  const stop = startNativePreview({
    invoke: (async (command: string, args: Record<string, unknown>) => {
      calls.push({ command, id: args.id });
      return command === 'open_local_preview' ? open() : undefined;
    }) as never,
    createPeer: () => {
      const peer: any = {
        connectionState: 'new', closed: false, remote: null, transceivers: [],
        addTransceiver: (kind: string, init: { direction: string }) => peer.transceivers.push([kind, init.direction]),
        createOffer: async () => ({ type: 'offer', sdp: 'offer' }),
        setLocalDescription: async () => {},
        setRemoteDescription: async (value: unknown) => { peer.remote = value; },
        close: () => { peer.closed = true; },
      };
      peers.push(peer);
      return peer;
    },
    createId: () => `id-${++next}`,
    retryMs: 5,
    graceMs: 5,
  }, (stream) => streams.push(stream));
  return { calls, peers, streams, stop };
}

test('pede so video e entrega o stream quando o primeiro quadro chega', async () => {
  const { peers, streams, stop } = setup(async () => 'answer');
  await flush();
  assert.deepEqual(peers[0].transceivers, [['video', 'recvonly']]);
  assert.deepEqual(peers[0].remote, { type: 'answer', sdp: 'answer' });
  const stream = {};
  const track: any = { muted: true };
  peers[0].ontrack({ track, streams: [stream] });
  assert.equal(streams.length, 0);
  track.onunmute();
  assert.equal(streams[0], stream);
  stop();
  assert.equal(peers[0].closed, true);
});

test('host sem transmissao: tenta de novo com outro id', async () => {
  let attempts = 0;
  const { calls, peers, stop } = setup(async () => {
    attempts += 1;
    if (attempts === 1) throw new Error('sem host');
    return 'answer';
  });
  await flush(40);
  assert.equal(peers.length, 2);
  assert.equal(peers[0].closed, true);
  assert.deepEqual(calls.filter((call) => call.command === 'open_local_preview').map((call) => call.id), ['id-1', 'id-2']);
  stop();
});

test('conexao que cai limpa o stream e refaz', async () => {
  const { peers, streams, stop } = setup(async () => 'answer');
  await flush();
  peers[0].connectionState = 'failed';
  peers[0].onconnectionstatechange();
  assert.deepEqual(streams, [null]);
  await flush(40);
  assert.equal(peers.length, 2);
  stop();
});

test('fechar enquanto o host responde encerra a sessao aceita e nao reconecta', async () => {
  let answer!: (value: string) => void;
  const { calls, peers, streams, stop } = setup(() => new Promise((resolve) => { answer = resolve; }));
  await flush();
  stop();
  answer('answer');
  await flush(30);
  assert.equal(calls[calls.length - 1]?.command, 'close_local_preview');
  assert.equal(peers.length, 1);
  assert.equal(peers[0].remote, null);
  assert.deepEqual(streams, []);
});
