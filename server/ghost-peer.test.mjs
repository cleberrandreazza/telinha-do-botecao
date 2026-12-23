import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

// Sobe o servidor de verdade: o defeito estava na entrada na sala, não num módulo isolado.
const PORT = 20_000 + Math.floor(Math.random() * 20_000);
let server;

before(async () => {
  server = spawn(process.execPath, [fileURLToPath(new URL('./index.mjs', import.meta.url))], {
    env: { ...process.env, PORT: String(PORT), DATABASE_URL: '', DISCORD_CLIENT_ID: '', DISCORD_BOT_TOKEN: '' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i += 1) {
    const ok = await fetch(`http://127.0.0.1:${PORT}/health`).then((r) => r.ok, () => false);
    if (ok) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('o servidor não subiu');
});

after(() => server?.kill());

async function connect() {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
  const inbox = [];
  const waiting = [];
  ws.on('message', (data) => {
    inbox.push(JSON.parse(data.toString()));
    for (const check of [...waiting]) check();
  });
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  const next = (type) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`sem ${type}`)), 3000);
    const check = () => {
      const index = inbox.findIndex((msg) => msg.type === type);
      if (index < 0) return;
      clearTimeout(timer);
      if (waiting.includes(check)) waiting.splice(waiting.indexOf(check), 1);
      resolve(inbox.splice(index, 1)[0]);
    };
    waiting.push(check);
    check();
  });
  return { ws, next, send: (msg) => ws.send(JSON.stringify(msg)) };
}

const desktop = { isDesktop: true, clientType: 'desktop', clientVersion: '99.0.0' };

async function roomWith(identity) {
  const host = await connect();
  host.send({ type: 'create-room', nickname: 'alex', clientId: 'cliente-alex' });
  const { code } = await host.next('room-created');
  const old = await connect();
  old.send({ type: 'join-room', code, nickname: 'zk', ...identity });
  const { peerId: oldId } = await old.next('room-joined');
  await host.next('peer-joined');
  return { host, code, old, oldId };
}

test('app que volta com o mesmo clientId substitui a conexão antiga ainda aberta', async () => {
  const identity = { clientId: 'cliente-zk-1', ...desktop };
  const { host, code, old, oldId } = await roomWith(identity);
  const back = await connect();
  back.send({ type: 'join-room', code, nickname: 'zk', ...identity });
  const joined = await back.next('room-joined');
  assert.deepEqual(joined.peers.map((peer) => peer.nickname), ['alex']);
  assert.equal((await host.next('peer-left')).peerId, oldId);
  assert.equal((await host.next('peer-joined')).peer.id, joined.peerId);
  for (const client of [host, old, back]) client.ws.terminate();
});

test('o encode preso da conexão antiga sai junto e não marca quem voltou como ao vivo', async () => {
  const identity = { clientId: 'cliente-zk-2', ...desktop };
  const { host, code, old } = await roomWith(identity);
  const encoder = await connect();
  encoder.send({ type: 'join-room', code, nickname: 'zk', clientId: identity.clientId, encoder: true });
  await encoder.next('room-joined');
  encoder.send({ type: 'start-sharing' });
  await host.next('sharing-started');
  const back = await connect();
  back.send({ type: 'join-room', code, nickname: 'zk', ...identity });
  const { peerId } = await back.next('room-joined');
  await host.next('sharing-stopped');
  const late = await connect();
  late.send({ type: 'join-room', code, nickname: 'juli', clientId: 'cliente-juli' });
  const list = (await late.next('room-joined')).peers;
  assert.equal(list.length, 2);
  assert.equal(list.find((peer) => peer.id === peerId).isSharing, false);
  for (const client of [host, old, encoder, back, late]) client.ws.terminate();
});

test('aba duplicada no navegador copia o clientId e as duas continuam na sala', async () => {
  const identity = { clientId: 'cliente-aba-1' };
  const { host, code, old, oldId } = await roomWith(identity);
  const tab = await connect();
  tab.send({ type: 'join-room', code, nickname: 'zk', ...identity });
  const { peers } = await tab.next('room-joined');
  assert.ok(peers.some((peer) => peer.id === oldId));
  for (const client of [host, old, tab]) client.ws.terminate();
});

test('mensagem torta não derruba o servidor', async () => {
  const client = await connect();
  for (const raw of ['null', '5', '[]', '{"type":"join-room","code":123}', '{"type":"join-room","code":{}}']) client.ws.send(raw);
  client.send({ type: 'create-room', nickname: 'alex', clientId: 'cliente-torto' });
  assert.ok((await client.next('room-created')).code);
  client.ws.terminate();
});

test('o clientId de uma pessoa não chega às outras, e ela ainda reconhece o que escreveu', async () => {
  const identity = { clientId: 'cliente-segredo-1', ...desktop };
  const { host, code, old } = await roomWith(identity);
  assert.notEqual((await host.next('room-notice')).clientId, identity.clientId);
  old.send({ type: 'chat-message', text: 'oi', clientId: identity.clientId });
  const seen = await host.next('chat-message');
  assert.ok(seen.clientId);
  assert.notEqual(seen.clientId, identity.clientId);
  assert.equal((await old.next('chat-message')).clientId, identity.clientId);

  const late = await connect();
  late.send({ type: 'join-room', code, nickname: 'juli', clientId: 'cliente-juli' });
  const { messages } = await late.next('chat-history');
  assert.equal(messages.find((entry) => entry.text === 'oi').clientId, seen.clientId);
  assert.ok(!JSON.stringify(messages).includes(identity.clientId));

  const back = await connect();
  back.send({ type: 'join-room', code, nickname: 'zk', ...identity });
  const mine = (await back.next('chat-history')).messages;
  assert.equal(mine.find((entry) => entry.text === 'oi').clientId, identity.clientId);
  for (const client of [host, old, late, back]) client.ws.terminate();
});

test('só o pai do plano de quem transmite consegue oferecer vídeo de relay', async () => {
  const { host: sharer, code, old: parent, oldId: parentId } = await roomWith({ clientId: 'cliente-pai-1', ...desktop });
  const join = async (nickname) => {
    const client = await connect();
    client.send({ type: 'join-room', code, nickname, clientId: `cliente-${nickname}`, ...desktop });
    return { ...client, id: (await client.next('room-joined')).peerId };
  };
  const child = await join('filho');
  const intruder = await join('intruso');
  const sharerId = (await child.next('chat-history')) && (await (async () => {
    parent.send({ type: 'chat-message', text: 'x' });
    sharer.send({ type: 'chat-message', text: 'sou eu' });
    for (;;) {
      const msg = await child.next('chat-message');
      if (msg.text === 'sou eu') return msg.from;
    }
  })());
  const plan = { type: 'relay-plan', streamId: 1, primaryRelayId: parentId, hops: [{ peerId: parentId, parentId: sharerId, hop: 1 }, { peerId: child.id, parentId, hop: 2 }] };
  const offer = (sdp) => ({ type: 'offer', to: child.id, purpose: 'native-relay', sharerId, sdp: { type: 'offer', sdp } });

  // Quem não transmite não manda plano.
  intruder.send({ ...plan, hops: [{ peerId: child.id, parentId: intruder.id, hop: 1 }] });
  sharer.send({ type: 'start-sharing' });
  await child.next('sharing-started');
  sharer.send(plan);
  assert.equal((await child.next('relay-plan')).from, sharerId);

  intruder.send(offer('falsa'));
  intruder.send({ ...offer('falsa'), sharerId: intruder.id, purpose: 'chat-file' });
  assert.equal((await child.next('offer')).purpose, 'chat-file');
  parent.send(offer('verdadeira'));
  assert.equal((await child.next('offer')).sdp.sdp, 'verdadeira');

  // Sair e voltar encerra aquela live: o plano dela não vale mais.
  sharer.send({ type: 'leave-room' });
  await child.next('peer-left');
  sharer.send({ type: 'join-room', code, nickname: 'alex', clientId: 'cliente-alex', ...desktop });
  await child.next('peer-joined');
  parent.send(offer('velha'));
  parent.send({ ...offer('nova'), purpose: 'chat-file' });
  assert.equal((await child.next('offer')).purpose, 'chat-file');
  for (const client of [sharer, parent, child, intruder]) client.ws.terminate();
});
