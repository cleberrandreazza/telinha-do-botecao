import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChatFileBridge, ChatFileCancelled } from './chatFileBridge.ts';

class FakeChannel {
  label = 'telinha-chat-file';
  readyState = 'connecting';
  binaryType = '';
  bufferedAmount = 0;
  sent: unknown[] = [];
  onopen?: () => void;
  onclose?: () => void;
  onmessage?: (event: { data: unknown }) => void;
  send(data: unknown) { this.sent.push(data); }
  close() { this.readyState = 'closed'; }
  open() { this.readyState = 'open'; this.onopen?.(); }
  requested() { return this.sent.map((item) => JSON.parse(String(item)).fileId); }
  meta(fileId: string, size: number) {
    this.onmessage?.({ data: JSON.stringify({ type: 'file-meta', fileId, name: 'a.bin', size, mimeType: 'x/y' }) });
  }
  bytes(size: number) { this.onmessage?.({ data: new ArrayBuffer(size) }); }
}

const connections: FakePeer[] = [];
class FakePeer {
  channel = new FakeChannel();
  connectionState = 'new';
  localDescription: unknown = null;
  onconnectionstatechange?: () => void;
  constructor() { connections.push(this); }
  createDataChannel() { return this.channel; }
  async createOffer() { return { type: 'offer', sdp: '' }; }
  async setLocalDescription(value: unknown) { this.localDescription = value; }
  close() {}
}
(globalThis as Record<string, unknown>).RTCPeerConnection = FakePeer;

/** Os tipos locais de `node:assert` não têm `rejects`. */
async function rejects(promise: Promise<unknown>, expected: RegExp | typeof ChatFileCancelled) {
  const error = await promise.then(() => null, (reason: Error) => reason);
  assert.ok(error, 'deveria ter falhado');
  assert.ok(expected instanceof RegExp ? expected.test(error!.message) : error instanceof expected, String(error));
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 5));
const file = (fileId: string, size = 10) => ({ fileId, name: 'a.bin', size, mimeType: 'x/y' });

function setup() {
  connections.length = 0;
  const bridge = new ChatFileBridge({ send() {} } as never, async () => ({}));
  return bridge;
}

test('download completo entrega o arquivo e avisa o progresso', async () => {
  const bridge = setup();
  const seen: number[] = [];
  const done = bridge.downloadFromPeer('ana', file('f1'), (pct) => seen.push(pct));
  await flush();
  const { channel } = connections[0];
  channel.open();
  await flush();
  channel.meta('f1', 10);
  channel.bytes(5);
  channel.bytes(5);
  assert.equal((await done).size, 10);
  assert.deepEqual(seen, [0, 50, 100]);
});

test('blocos pequenos nao repetem a mesma porcentagem', async () => {
  const bridge = setup();
  const seen: number[] = [];
  const done = bridge.downloadFromPeer('ana', file('f1', 1000), (pct) => seen.push(pct));
  await flush();
  const { channel } = connections[0];
  channel.open();
  await flush();
  channel.meta('f1', 1000);
  for (let i = 0; i < 1000; i += 1) channel.bytes(1);
  await done;
  assert.equal(seen.length, 101);
});

test('quem enviou cai no meio: o download falha em vez de ficar preso', async () => {
  const bridge = setup();
  const done = bridge.downloadFromPeer('ana', file('f1'), () => {});
  const failed = rejects(done, /conexão fechada/);
  await flush();
  connections[0].channel.open();
  await flush();
  connections[0].channel.meta('f1', 10);
  connections[0].channel.bytes(5);
  bridge.closePeer('ana');
  await failed;
});

test('cancelar solta o download, e baixar de novo comeca numa conexao nova', async () => {
  const bridge = setup();
  const first = bridge.downloadFromPeer('ana', file('f1'), () => {});
  const cancelled = rejects(first, ChatFileCancelled);
  await flush();
  const old = connections[0].channel;
  old.open();
  await flush();
  old.meta('f1', 10);
  bridge.cancelDownload('f1');
  await cancelled;

  const second = bridge.downloadFromPeer('ana', file('f1'), () => {});
  await flush();
  assert.equal(connections.length, 2);
  // O fechamento atrasado do canal antigo não pode derrubar o novo.
  old.onclose?.();
  const { channel } = connections[1];
  channel.open();
  await flush();
  channel.meta('f1', 4);
  channel.bytes(4);
  assert.equal((await second).size, 4);
});

test('cancelar enquanto conecta tambem solta', async () => {
  const bridge = setup();
  const done = bridge.downloadFromPeer('ana', file('f1'), () => {});
  const cancelled = rejects(done, ChatFileCancelled);
  await flush();
  bridge.cancelDownload('f1');
  await cancelled;
});

test('dois arquivos da mesma pessoa baixam um por vez, sem misturar os bytes', async () => {
  const bridge = setup();
  const a = bridge.downloadFromPeer('ana', file('f1', 4), () => {});
  const b = bridge.downloadFromPeer('ana', file('f2', 6), () => {});
  await flush();
  const { channel } = connections[0];
  channel.open();
  await flush();
  assert.deepEqual(channel.requested(), ['f1']);
  channel.meta('f1', 4);
  channel.bytes(4);
  assert.equal((await a).size, 4);
  await flush();
  assert.deepEqual(channel.requested(), ['f1', 'f2']);
  channel.meta('f2', 6);
  channel.bytes(6);
  assert.equal((await b).size, 6);
});

test('cancelar um arquivo na fila nao derruba o que esta baixando', async () => {
  const bridge = setup();
  const a = bridge.downloadFromPeer('ana', file('f1', 4), () => {});
  const b = bridge.downloadFromPeer('ana', file('f2', 6), () => {});
  const cancelled = rejects(b, ChatFileCancelled);
  await flush();
  const { channel } = connections[0];
  channel.open();
  await flush();
  bridge.cancelDownload('f2');
  channel.meta('f1', 4);
  channel.bytes(4);
  assert.equal((await a).size, 4);
  await cancelled;
  assert.deepEqual(channel.requested(), ['f1']);
});

test('cancelar antes de a conexao existir solta na hora e nao pede o arquivo depois', async () => {
  connections.length = 0;
  let ready: (ice: object) => void = () => {};
  const bridge = new ChatFileBridge({ send() {} } as never, () => new Promise((resolve) => { ready = resolve; }));
  const done = bridge.downloadFromPeer('ana', file('f1'), () => {});
  const cancelled = rejects(done, ChatFileCancelled);
  await flush();
  bridge.cancelDownload('f1');
  await cancelled;
  ready({});
  await flush();
  connections[0].channel.open();
  await flush();
  assert.deepEqual(connections[0].channel.requested(), []);
});
