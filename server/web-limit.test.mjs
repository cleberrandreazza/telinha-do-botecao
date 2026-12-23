import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

// Servidor de verdade: o limite depende de quem está na sala, do plano e da fila juntos.
const PORT = 20_000 + Math.floor(Math.random() * 20_000);
let server;

before(async () => {
  server = spawn(process.execPath, [fileURLToPath(new URL('./index.mjs', import.meta.url))], {
    env: { ...process.env, PORT: String(PORT), DATABASE_URL: '', DISCORD_CLIENT_ID: '', DISCORD_BOT_TOKEN: '', RELAY_TREE: '', MAX_WEB_VIEWERS_PER_STREAM: '2' },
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

const SOON = 5_000;

async function connect() {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
  const inbox = [];
  const waiting = new Set();
  ws.on('message', (data) => {
    inbox.push(JSON.parse(data.toString()));
    for (const check of [...waiting]) check();
  });
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  const next = (match, what = match) => new Promise((resolve, reject) => {
    const fits = typeof match === 'string' ? (msg) => msg.type === match : match;
    const timer = setTimeout(() => { waiting.delete(check); reject(new Error(`sem ${what}`)); }, SOON);
    const check = () => {
      const index = inbox.findIndex(fits);
      if (index < 0) return;
      clearTimeout(timer);
      waiting.delete(check);
      resolve(inbox.splice(index, 1)[0]);
    };
    waiting.add(check);
    check();
  });
  return { ws, inbox, next, send: (msg) => ws.send(JSON.stringify(msg)) };
}

const app = { isDesktop: true, clientType: 'desktop', clientVersion: '99.0.0' };

/** Uma live com `apps` pessoas no app já assistindo. */
async function live(apps) {
  const host = await connect();
  host.send({ type: 'create-room', nickname: 'host', ...app });
  const { code, peerId: hostId } = await host.next('room-created');
  host.send({ type: 'start-sharing', transmissionId: 't1' });
  const join = async (nickname, identity = {}) => {
    const viewer = await connect();
    viewer.send({ type: 'join-room', code, nickname, ...identity });
    viewer.id = (await viewer.next('room-joined')).peerId;
    return viewer;
  };
  /** Pede a live e diz se entrou. */
  const ask = async (viewer) => {
    viewer.send({ type: 'request-stream', sharerId: hostId });
    const take = (inbox, fits) => {
      const index = inbox.findIndex(fits);
      return index < 0 ? null : inbox.splice(index, 1)[0];
    };
    for (let waited = 0; waited < SOON; waited += 10) {
      if (take(host.inbox, (msg) => msg.type === 'stream-requested' && msg.from === viewer.id)) return true;
      const refused = take(viewer.inbox, (msg) => msg.type === 'stream-web-limit');
      if (refused) return refused;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`sem resposta para ${viewer.id}`);
  };
  const plan = (webTreeSlots) => host.send({ type: 'relay-plan', streamId: 1, primaryRelayId: null, secondaryRelayId: null, hops: [], webTreeSlots });
  const relayers = [];
  for (let i = 0; i < apps; i += 1) {
    relayers.push(await join(`app${i}`, app));
    assert.equal(await ask(relayers[i]), true, 'quem está no app sempre entra');
  }
  const webs = async (count) => Promise.all(Array.from({ length: count }, (_, i) => join(`web${i}`)));
  return { host, hostId, ask, plan, webs, relayers, join };
}

/** Garante que o servidor já tratou tudo o que este socket mandou antes. */
async function settle(peer) {
  peer.send({ type: 'update-profile', nickname: 'x' });
  await peer.next('peer-updated');
}

for (const [apps, slots, limit] of [[0, 0, 2], [1, 3, 5], [2, 6, 8], [4, 10, 12], [8, 18, 20]]) {
  test(`com ${apps} no app cabem ${limit} navegadores, mesmo pedindo todos juntos`, async () => {
    const room = await live(apps);
    room.plan(slots);
    await settle(room.host);
    const viewers = await room.webs(limit + 2);
    const answers = await Promise.all(viewers.map(room.ask));
    assert.equal(answers.filter((answer) => answer === true).length, limit);
    const refused = answers.filter((answer) => answer !== true);
    assert.equal(refused.length, 2);
    assert.equal(refused[0].limit, limit);
    assert.match(refused[0].message, /aguarde/);
    // Quem está no app não conta nem é barrado.
    assert.equal(await room.ask(await room.join('atrasado', app)), true);
  });
}

test('sem número válido do app o limite volta a 2', async () => {
  for (const bad of [undefined, 'muitas', -3, 9_999]) {
    const room = await live(2);
    room.plan(bad);
    await settle(room.host);
    const viewers = await room.webs(3);
    assert.equal(await room.ask(viewers[0]), true);
    assert.equal(await room.ask(viewers[1]), true);
    assert.equal((await room.ask(viewers[2])).limit, 2, String(bad));
  }
});

test('quem repassa sai no meio: ninguém cai, e a fila só anda quando sobra vaga de novo', async () => {
  const room = await live(1);
  room.plan(3);
  await settle(room.host);
  const viewers = await room.webs(7);
  for (let i = 0; i < 5; i += 1) assert.equal(await room.ask(viewers[i]), true);
  assert.equal((await room.ask(viewers[5])).limit, 5);
  assert.equal((await room.ask(viewers[6])).limit, 5);

  room.relayers[0].send({ type: 'leave-room' });
  room.plan(0);
  await settle(room.host);
  // Uma pessoa sai, mas ainda há mais gente do que cabe.
  viewers[0].send({ type: 'stop-watching', sharerId: room.hostId });
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  assert.equal(viewers[5].inbox.some((msg) => msg.type === 'stream-web-ready'), false);
  for (const viewer of viewers.slice(1, 5)) {
    assert.equal(viewer.inbox.some((msg) => msg.type === 'stream-web-limit' || msg.type === 'sharing-stopped'), false, 'quem assiste continua');
  }

  for (const viewer of viewers.slice(1, 4)) viewer.send({ type: 'stop-watching', sharerId: room.hostId });
  await viewers[5].next('stream-web-ready');
  assert.equal(await room.ask(viewers[5]), true);
  assert.equal(viewers[6].inbox.some((msg) => msg.type === 'stream-web-ready'), false, 'só havia uma vaga');
});

test('quem desiste da fila perde o lugar para o próximo', async () => {
  const room = await live(0);
  const viewers = await room.webs(4);
  assert.equal(await room.ask(viewers[0]), true);
  assert.equal(await room.ask(viewers[1]), true);
  assert.equal((await room.ask(viewers[2])).limit, 2);
  assert.equal((await room.ask(viewers[3])).limit, 2);
  viewers[2].send({ type: 'leave-web-queue', sharerId: room.hostId });
  await settle(viewers[2]);
  viewers[0].send({ type: 'leave-room' });
  await viewers[3].next('stream-web-ready');
  assert.equal(await room.ask(viewers[3]), true);
  assert.equal(viewers[2].inbox.some((msg) => msg.type === 'stream-web-ready'), false);
});
