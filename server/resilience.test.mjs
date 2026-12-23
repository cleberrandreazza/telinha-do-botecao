import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import net from 'node:net';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

// Servidor de verdade com o Discord ligado: um erro sem tratamento fecha o processo e todas as salas.
const PORT = 40_000 + Math.floor(Math.random() * 9_000);
const dbSockets = new Set();
let dbDown = false;
let db;
let server;

const frame = (type, body = Buffer.alloc(0)) => {
  const head = Buffer.alloc(5);
  head.write(type);
  head.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
};
const READY = frame('Z', Buffer.from('I'));
const DONE = frame('C', Buffer.from('OK\0'));
const REPLIES = { Q: Buffer.concat([DONE, READY]), P: frame('1'), B: frame('2'), D: frame('n'), E: DONE, S: READY };

/** Postgres de mentira: aceita qualquer comando e não devolve linhas. */
function fakeDatabase() {
  return net.createServer((socket) => {
    socket.on('error', () => {});
    if (dbDown) { socket.destroy(); return; }
    dbSockets.add(socket);
    let started = false;
    let buffer = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        const lengthAt = started ? 1 : 0;
        if (buffer.length < lengthAt + 4) return;
        const size = buffer.readInt32BE(lengthAt) + lengthAt;
        if (buffer.length < size) return;
        const type = String.fromCharCode(buffer[0]);
        buffer = buffer.subarray(size);
        if (started) {
          if (REPLIES[type]) socket.write(REPLIES[type]);
        } else {
          started = true;
          socket.write(Buffer.concat([frame('R', Buffer.alloc(4)), READY]));
        }
      }
    });
  });
}

const alive = () => fetch(`http://127.0.0.1:${PORT}/health`).then((r) => r.ok, () => false);

function rawGet(path) {
  return new Promise((resolve) => {
    let out = '';
    const socket = net.connect(PORT, '127.0.0.1', () => {
      socket.write(`GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`);
    });
    socket.on('data', (chunk) => { out += chunk; });
    socket.on('error', () => {});
    socket.on('close', () => resolve(out.split('\r\n')[0]));
  });
}

const profile = () => fetch(`http://127.0.0.1:${PORT}/discord/me`, {
  method: 'POST',
  headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
  body: JSON.stringify({ sessionToken: 'a'.repeat(43) }),
}).then((r) => r.status);

before(async () => {
  db = fakeDatabase();
  await new Promise((resolve) => { db.listen(0, '127.0.0.1', resolve); });
  server = spawn(process.execPath, [fileURLToPath(new URL('./index.mjs', import.meta.url))], {
    env: {
      ...process.env,
      PORT: String(PORT),
      DATABASE_URL: `postgres://u:p@127.0.0.1:${db.address().port}/d?sslmode=disable`,
      DISCORD_CLIENT_ID: '12345678901234567',
      DISCORD_CLIENT_SECRET: 'x',
      DISCORD_BOT_TOKEN: '',
      DISCORD_REDIRECT_URI: `http://localhost:${PORT}/discord/callback`,
      DISCORD_TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
      PUBLIC_WEB_URL: 'http://localhost:3000',
    },
    stdio: 'ignore',
  });
  // 401 (e não 404) quer dizer que a integração com o Discord terminou de subir.
  for (let i = 0; i < 100; i += 1) {
    if (await profile().catch(() => 0) === 401) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('o servidor não subiu com o Discord ligado');
});

after(() => {
  server?.kill();
  for (const socket of dbSockets) socket.destroy();
  db?.close();
});

test('endereço torto não derruba o servidor', async () => {
  for (const path of ['//', 'http://[']) assert.match(await rawGet(path), /^HTTP\/1\.1 [45]\d\d/);
  assert.equal(await alive(), true);
});

test('banco que cai não derruba o servidor nem deixa pedido sem resposta', async () => {
  dbDown = true;
  for (const socket of dbSockets) socket.destroy();
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(await alive(), true);
  assert.equal(await profile(), 500);

  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  const error = new Promise((resolve) => {
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.type === 'error') resolve(msg.message);
    });
  });
  ws.send(JSON.stringify({ type: 'join-room', code: 'ABC234', nickname: 'x' }));
  assert.equal(await error, 'Sala não encontrada.');
  ws.terminate();
  assert.equal(await alive(), true);
});
