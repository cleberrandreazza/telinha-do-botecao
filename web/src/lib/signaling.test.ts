import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { helloIdentity, withDiscordIdentity } from './signaling.ts';

(globalThis as unknown as { __DESKTOP_VERSION__: string }).__DESKTOP_VERSION__ = '0.0.0';

class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static created: FakeSocket[] = [];
  readyState = FakeSocket.CONNECTING;
  sent: string[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readonly url: string;
  constructor(url: string) {
    this.url = url;
    FakeSocket.created.push(this);
  }
  send(data: string) { this.sent.push(data); }
  close() { this.closed = true; this.readyState = FakeSocket.CLOSED; }
  open() { this.readyState = FakeSocket.OPEN; this.onopen?.(); }
  receive(msg: unknown) { this.onmessage?.({ data: JSON.stringify(msg) }); }
  serverClosed() { this.readyState = FakeSocket.CLOSED; this.onclose?.(); }
}
(globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeSocket;

const { SignalingClient, signalingIsStale, STALE_AFTER_MS } = await import('./signaling.ts');

test('heartbeat sem resposta além do limite é conexão morta; resposta zera a espera', () => {
  assert.equal(signalingIsStale(null, 100_000), false);
  assert.equal(signalingIsStale(1_000, 1_000 + STALE_AFTER_MS), false);
  assert.equal(signalingIsStale(1_000, 1_001 + STALE_AFTER_MS), true);
});

test('socket que para de responder é derrubado, avisa a queda e reconecta', async () => {
  mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: 0 });
  FakeSocket.created = [];
  try {
    const client = new SignalingClient('ws://teste');
    let drops = 0;
    client.onDrop(() => { drops += 1; });
    const connected = client.connect();
    FakeSocket.created[0].open();
    await connected;
    assert.equal(client.connected, true);

    // O servidor responde: nada cai.
    for (let i = 0; i < 6; i += 1) {
      mock.timers.tick(5_000);
      FakeSocket.created[0].receive({ type: 'heartbeat-ack' });
    }
    assert.equal(drops, 0);

    // O servidor some sem fechar o socket: o heartbeat de 35 s fica sem resposta.
    // Aos 50 s faz 15 s (ainda no limite); aos 55 s passa e a conexão cai.
    for (let i = 0; i < 4; i += 1) mock.timers.tick(5_000);
    assert.equal(drops, 0);
    mock.timers.tick(5_000);
    assert.equal(drops, 1);
    assert.equal(client.connected, false);
    assert.equal(FakeSocket.created[0].closed, true);

    // Reconecta sozinho em 3 s com um socket novo.
    mock.timers.tick(3_000);
    assert.equal(FakeSocket.created.length, 2);
    client.disconnect();
  } finally {
    mock.timers.reset();
  }
});

test('sair de propósito não conta como queda', async () => {
  FakeSocket.created = [];
  const client = new SignalingClient('ws://teste');
  let drops = 0;
  client.onDrop(() => { drops += 1; });
  const connected = client.connect();
  FakeSocket.created[0].open();
  await connected;
  client.disconnect();
  assert.equal(drops, 0);
});

test('o servidor fechar o socket conta como queda uma vez', async () => {
  mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: 0 });
  FakeSocket.created = [];
  try {
    const client = new SignalingClient('ws://teste');
    let drops = 0;
    client.onDrop(() => { drops += 1; });
    const connected = client.connect();
    FakeSocket.created[0].open();
    await connected;
    FakeSocket.created[0].serverClosed();
    assert.equal(drops, 1);
    client.disconnect();
    assert.equal(drops, 1);
  } finally {
    mock.timers.reset();
  }
});


test('hello do app com transmissão nativa se anuncia como desktop', () => {
  assert.deepEqual(helloIdentity(true), { clientType: 'desktop', isDesktop: true });
});

test('hello do Linux e do site se anuncia como site', () => {
  assert.deepEqual(helloIdentity(false), { clientType: 'web', isDesktop: false });
});

test('app Linux segue o Discord como app e volta a ser site em seguida', () => {
  const follow = { type: 'discord-voice-state', discordSession: 'x', follow: true } as const;
  const sent = withDiscordIdentity(follow, true, '1.2.3');
  assert.deepEqual(sent.map((msg) => (msg.type === 'hello' ? msg.isDesktop : msg.type)), [true, 'discord-voice-state', false]);
  assert.deepEqual(withDiscordIdentity(follow, false, '1.2.3'), [follow]);
  assert.deepEqual(withDiscordIdentity({ type: 'heartbeat' }, true, '1.2.3'), [{ type: 'heartbeat' }]);
});
