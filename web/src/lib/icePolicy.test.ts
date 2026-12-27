import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  directIceServers,
  ensureIceServers,
  iceServersFromEnv,
  iceTestHooks,
  iceTransportPolicy,
  resetIceCacheForTests,
  shouldHoldIceCandidate,
  turnServerUrls,
  turnServersFromPayload,
  uniqueIceCandidates,
} from './icePolicy.ts';

test('TURN próprio substitui o relay público e aceita turns', () => {
  const servers = iceServersFromEnv({
    url: 'turns:turn.example:443',
    user: 'conta',
    password: 'segredo',
  });
  const turn = servers.find((server) => server.username === 'conta');
  assert.deepEqual(turn?.urls, ['turns:turn.example:443']);
  assert.equal(turn?.credential, 'segredo');
  assert.equal(servers.some((server) => JSON.stringify(server.urls).includes('openrelayproject')), false);
  assert.deepEqual(turnServerUrls('turn.example', 'tcp'), ['turn:turn.example:443?transport=tcp']);
  assert.deepEqual(turnServerUrls('turn.example', 'udp'), [
    'turn:turn.example:3478',
    'turn:turn.example:443?transport=tcp',
  ]);
});

test('sem variável não anuncia relay: o público responde 400', () => {
  const servers = iceServersFromEnv({});
  assert.equal(servers.some((server) => JSON.stringify(server.urls).includes('stun.l.google.com')), true);
  assert.equal(servers.some((server) => JSON.stringify(server.urls).includes('turn:')), false);
});

test('candidato repetido não entra de novo e a ordem fica', () => {
  const lines = uniqueIceCandidates([
    { candidate: 'a host' },
    { candidate: 'b srflx' },
    { candidate: 'a host' },
  ]);
  assert.deepEqual(lines.map((line) => line.candidate), ['a host', 'b srflx']);
});

test('candidato que chega antes da offer fica na fila', () => {
  assert.equal(shouldHoldIceCandidate(false, false), true);
  assert.equal(shouldHoldIceCandidate(true, false), true);
  assert.equal(shouldHoldIceCandidate(true, true), false);
});

test('force relay só liga com a flag de teste', () => {
  assert.equal(iceTransportPolicy(false), 'all');
  assert.equal(iceTransportPolicy(true), 'relay');
});

const TURN_PAYLOAD = {
  iceServers: [
    { urls: ['turn:turn.exemplo.com:3478?transport=udp', 'turn:turn.exemplo.com:3478?transport=tcp'], username: 'usuario-falso', credential: 'senha-falsa' },
    { urls: ['stun:stun.exemplo.com:3478'] },
    { urls: 'turns:turn2.exemplo.com:5349', username: 'outro-falso', credential: 'outra-falsa' },
  ],
};

/** Liga o fetch e o relógio falsos; devolve a contagem de chamadas e o avanço do tempo. */
function fakeTurnApi(respond: (signal: AbortSignal) => Promise<Response> | Response) {
  const state = { calls: 0, now: 1_000_000 };
  iceTestHooks.now = () => state.now;
  iceTestHooks.credentialsUrl = () => 'https://sinal.exemplo.com/api/turn/credentials';
  iceTestHooks.fetch = (_url, init) => {
    state.calls += 1;
    return Promise.resolve().then(() => respond(init?.signal as AbortSignal));
  };
  return state;
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function restoreTurnApi() {
  iceTestHooks.now = () => Date.now();
  iceTestHooks.fetch = (...args) => globalThis.fetch(...args);
  iceTestHooks.credentialsUrl = () => 'https://sinal.exemplo.com/api/turn/credentials';
  resetIceCacheForTests();
}

test('vários iceServers com TURN entram todos; o que não é turn é ignorado', () => {
  const servers = turnServersFromPayload(TURN_PAYLOAD);
  assert.equal(servers.length, 2);
  assert.deepEqual(servers[0].urls, ['turn:turn.exemplo.com:3478?transport=udp', 'turn:turn.exemplo.com:3478?transport=tcp']);
  assert.equal(servers[0].username, 'usuario-falso');
  assert.equal(servers[1].credential, 'outra-falsa');
  assert.deepEqual(servers[1].urls, ['turns:turn2.exemplo.com:5349']);
});

test('formato antigo de uma URL só continua aceito e lixo vira lista vazia', () => {
  assert.deepEqual(turnServersFromPayload({ urls: 'turn:antigo.exemplo.com:3478', username: 'u', password: 'p' }), [
    { urls: ['turn:antigo.exemplo.com:3478'], username: 'u', credential: 'p' },
  ]);
  assert.deepEqual(turnServersFromPayload({ iceServers: [{ urls: 'turn:x:1', username: 'u' }] }), []);
  assert.deepEqual(turnServersFromPayload(null), []);
  assert.deepEqual(turnServersFromPayload('texto'), []);
});

test('prazo de 3 s estourado: só STUN, sem lançar', async () => {
  restoreTurnApi();
  fakeTurnApi((signal) => new Promise<Response>((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new DOMException('abortado', 'AbortError')));
  }));
  const servers = await ensureIceServers();
  assert.equal(servers.some((server) => JSON.stringify(server.urls).includes('turn:')), false);
  assert.equal(servers.some((server) => JSON.stringify(server.urls).includes('stun.l.google.com')), true);
  restoreTurnApi();
});

test('falha tenta de novo só depois de 60 s; sucesso fica 6 h em cache', async () => {
  restoreTurnApi();
  const api = fakeTurnApi(() => jsonResponse({ error: 'x' }, 500));
  await ensureIceServers();
  assert.equal(api.calls, 1);
  api.now += 59_000;
  await ensureIceServers();
  assert.equal(api.calls, 1, 'dentro de 60 s não repete');
  api.now += 2_000;
  iceTestHooks.fetch = () => { api.calls += 1; return Promise.resolve(jsonResponse(TURN_PAYLOAD)); };
  const after = await ensureIceServers();
  assert.equal(api.calls, 2, 'depois de 60 s tenta de novo');
  assert.equal(after.some((server) => JSON.stringify(server.urls).includes('turn.exemplo.com')), true);
  api.now += 5 * 60 * 60 * 1000;
  await ensureIceServers();
  assert.equal(api.calls, 2, 'sucesso em cache por 6 h');
  api.now += 2 * 60 * 60 * 1000;
  await ensureIceServers();
  assert.equal(api.calls, 3, 'passadas 6 h busca de novo');
  restoreTurnApi();
});

test('chamadas simultâneas dividem um só fetch', async () => {
  restoreTurnApi();
  const api = fakeTurnApi(() => jsonResponse(TURN_PAYLOAD));
  const [a, b, c] = await Promise.all([ensureIceServers(), ensureIceServers(), ensureIceServers()]);
  assert.equal(api.calls, 1);
  assert.equal(a.length, b.length);
  assert.equal(b.length, c.length);
  restoreTurnApi();
});

test('arquivos e a festa usam só o env, sem TURN da API', () => {
  assert.equal(directIceServers().some((server) => JSON.stringify(server.urls).includes('turn:')), false);
  const direct = iceServersFromEnv({ url: 'free.exemplo.com', user: 'u', password: 'p' });
  assert.equal(direct.some((server) => JSON.stringify(server.urls).includes('turn:free.exemplo.com:3478')), true);
});
