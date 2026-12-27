import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTurnCredentialsHandler, createTurnRateLimiter, turnIceServers, turnUrlList } from './turn-credentials.mjs';

const ENV = { TURN_URL: 'free.exemplo.com:3478', TURN_USER: 'usuario-falso', TURN_PASSWORD: 'senha-falsa', PUBLIC_WEB_URL: 'https://site.exemplo.com' };

/** Resposta falsa: guarda status, cabeçalhos e corpo. */
function fakeRes() {
  return {
    statusCode: null,
    headers: {},
    body: '',
    writeHead(status, headers = {}) { this.statusCode = status; Object.assign(this.headers, headers); },
    end(chunk = '') { this.body += chunk; },
  };
}

function fakeReq({ method = 'GET', origin, ip = '203.0.113.7' } = {}) {
  const headers = { 'x-forwarded-for': ip };
  if (origin !== undefined) headers.origin = origin;
  return { method, headers, socket: { remoteAddress: '10.0.0.1' } };
}

function call(handler, opts) {
  const res = fakeRes();
  handler(fakeReq(opts), res);
  return res;
}

test('TURN_URL com host, host:porta, turn: e turns: vira as URLs certas', () => {
  assert.deepEqual(turnUrlList('free.exemplo.com'), ['turn:free.exemplo.com:3478?transport=udp', 'turn:free.exemplo.com:3478?transport=tcp']);
  assert.deepEqual(turnUrlList('free.exemplo.com:3478'), ['turn:free.exemplo.com:3478?transport=udp', 'turn:free.exemplo.com:3478?transport=tcp']);
  assert.deepEqual(turnUrlList('turn:free.exemplo.com:3478'), ['turn:free.exemplo.com:3478?transport=udp', 'turn:free.exemplo.com:3478?transport=tcp']);
  assert.deepEqual(turnUrlList('turn:free.exemplo.com:80?transport=tcp'), ['turn:free.exemplo.com:80?transport=tcp']);
  assert.deepEqual(turnUrlList('free.exemplo.com?transport=udp'), ['turn:free.exemplo.com:3478?transport=udp']);
  assert.deepEqual(turnUrlList('turns:free.exemplo.com:443'), ['turns:free.exemplo.com:443']);
  assert.deepEqual(turnUrlList('turns:free.exemplo.com'), ['turns:free.exemplo.com:5349']);
});

test('nunca duplica a porta nem a URL inteira', () => {
  for (const raw of ['turn:h.exemplo.com:3478', 'h.exemplo.com:3478', 'turn:h.exemplo.com:3478?transport=udp']) {
    for (const url of turnUrlList(raw)) assert.equal((url.match(/:\d+/g) || []).length, 1, url);
  }
});

test('sem URL, usuário ou senha não há TURN', () => {
  assert.equal(turnIceServers({}), null);
  assert.equal(turnIceServers({ ...ENV, TURN_USER: '' }), null);
  assert.equal(turnIceServers({ ...ENV, TURN_PASSWORD: '   ' }), null);
  assert.equal(turnIceServers({ ...ENV, TURN_URL: '' }), null);
});

test('com configuração devolve a lista de iceServers', () => {
  assert.deepEqual(turnIceServers(ENV), [{
    urls: ['turn:free.exemplo.com:3478?transport=udp', 'turn:free.exemplo.com:3478?transport=tcp'],
    username: 'usuario-falso',
    credential: 'senha-falsa',
  }]);
});

test('origem permitida recebe 200 com CORS e sem cache', () => {
  const handler = createTurnCredentialsHandler({ env: ENV });
  const res = call(handler, { origin: 'https://site.exemplo.com' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['Access-Control-Allow-Origin'], 'https://site.exemplo.com');
  assert.equal(res.headers.Vary, 'Origin');
  assert.equal(res.headers['Cache-Control'], 'no-store');
  assert.equal(res.headers['Content-Type'], 'application/json');
  assert.equal(JSON.parse(res.body).iceServers[0].username, 'usuario-falso');
});

test('localhost, tauri e 127.0.0.1 são aceitos', () => {
  const handler = createTurnCredentialsHandler({ env: ENV });
  for (const origin of ['http://localhost:3000', 'http://127.0.0.1:3000', 'tauri://localhost', 'http://tauri.localhost']) {
    assert.equal(call(handler, { origin }).statusCode, 200, origin);
  }
});

test('origem fora da lista leva 403 e nenhuma credencial', () => {
  const handler = createTurnCredentialsHandler({ env: ENV });
  const res = call(handler, { origin: 'https://outro-site.exemplo.com' });
  assert.equal(res.statusCode, 403);
  assert.equal(res.headers['Access-Control-Allow-Origin'], undefined);
  assert.equal(res.body.includes('senha-falsa'), false);
});

test('sem cabeçalho Origin leva 403', () => {
  const handler = createTurnCredentialsHandler({ env: ENV });
  const res = call(handler, {});
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.includes('senha-falsa'), false);
});

test('sem configuração responde 404 com erro em JSON', () => {
  const handler = createTurnCredentialsHandler({ env: {} });
  const res = call(handler, { origin: 'http://localhost:3000' });
  assert.equal(res.statusCode, 404);
  assert.equal(typeof JSON.parse(res.body).error, 'string');
});

test('OPTIONS de origem permitida responde 204', () => {
  const handler = createTurnCredentialsHandler({ env: ENV });
  const res = call(handler, { method: 'OPTIONS', origin: 'https://site.exemplo.com' });
  assert.equal(res.statusCode, 204);
  assert.equal(res.headers['Access-Control-Allow-Origin'], 'https://site.exemplo.com');
});

test('outro método responde 405', () => {
  const handler = createTurnCredentialsHandler({ env: ENV });
  assert.equal(call(handler, { method: 'POST', origin: 'http://localhost:3000' }).statusCode, 405);
  assert.equal(call(handler, { method: 'DELETE', origin: 'http://localhost:3000' }).statusCode, 405);
});

test('limite de 30 pedidos por IP vira 429 e volta depois da janela', () => {
  let clock = 0;
  const handler = createTurnCredentialsHandler({ env: ENV, now: () => clock });
  for (let i = 0; i < 30; i += 1) assert.equal(call(handler, { origin: 'http://localhost:3000' }).statusCode, 200);
  const blocked = call(handler, { origin: 'http://localhost:3000' });
  assert.equal(blocked.statusCode, 429);
  assert.ok(Number(blocked.headers['Retry-After']) > 0);
  assert.equal(call(handler, { origin: 'http://localhost:3000', ip: '198.51.100.1' }).statusCode, 200, 'outro IP segue');
  clock = 10 * 60 * 1000 + 1;
  assert.equal(call(handler, { origin: 'http://localhost:3000' }).statusCode, 200);
});

test('limitador tira IPs vencidos e tem teto de chaves', () => {
  let clock = 0;
  const limiter = createTurnRateLimiter({ now: () => clock, maxKeys: 3, limit: 1, windowMs: 1000 });
  limiter.take('a'); limiter.take('b'); limiter.take('c');
  assert.equal(limiter.size(), 3);
  clock = 2000;
  limiter.take('d');
  assert.equal(limiter.size(), 1, 'os vencidos saíram');
  limiter.take('e'); limiter.take('f'); limiter.take('g');
  assert.equal(limiter.size(), 3, 'nunca passa do teto');
});

test('integração: index.mjs serve a rota com TURN_* falsas', async () => {
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const child = spawn(process.execPath, [fileURLToPath(new URL('./index.mjs', import.meta.url))], {
    env: { ...process.env, PORT: String(port), DATABASE_URL: '', DISCORD_CLIENT_ID: '', DISCORD_BOT_TOKEN: '', PUBLIC_WEB_URL: 'https://site.exemplo.com', TURN_URL: 'free.exemplo.com:3478', TURN_USER: 'usuario-falso', TURN_PASSWORD: 'senha-falsa' },
    stdio: 'ignore',
  });
  try {
    let up = false;
    for (let i = 0; i < 100 && !up; i += 1) {
      up = await fetch(`http://127.0.0.1:${port}/health`).then((r) => r.ok, () => false);
      if (!up) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(up, 'o servidor não subiu');
    const ok = await fetch(`http://127.0.0.1:${port}/api/turn/credentials`, { headers: { Origin: 'https://site.exemplo.com' } });
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.iceServers[0].username, 'usuario-falso');
    const denied = await fetch(`http://127.0.0.1:${port}/api/turn/credentials`, { headers: { Origin: 'https://ruim.exemplo.com' } });
    assert.equal(denied.status, 403);
  } finally {
    child.kill();
  }
});
