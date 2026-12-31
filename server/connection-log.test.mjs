import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { createConnectionLog } from './connection-log.mjs';

// Relógio e timers falsos: a janela de 20 s passa com advance(), sem esperar de verdade.
function clock(extra = {}) {
  let t = 1_000;
  const timers = new Set();
  const lines = [];
  const log = createConnectionLog({
    write: (line) => lines.push(line),
    now: () => t,
    setTimer: (fn, ms) => {
      const timer = { fn, at: t + ms, unref() { return this; } };
      timers.add(timer);
      return timer;
    },
    clearTimer: (timer) => timers.delete(timer),
    ...extra,
  });
  return {
    log,
    lines,
    timers,
    advance(ms) {
      t += ms;
      for (const timer of [...timers]) if (timer.at <= t && timers.delete(timer)) timer.fn();
    },
  };
}

const app = (id, version = '0.1.42') => ({ id, kind: 'app', version });
const site = (id) => ({ id, kind: 'site', version: null });

test('sem offer, a linha diz sem-offer e fecha quando a janela acaba', () => {
  const c = clock();
  c.log.requested({ linkId: 'L1', viewer: site('p7'), sharer: app('p3') });
  c.advance(20_000);
  assert.deepEqual(c.lines, [
    '[conexao] espectador=p7(site) transmissor=p3(app 0.1.42) etapa=sem-offer pedidos=1 offer=- answer=- rotas-transmissor=- rotas-espectador=- ipv6-transmissor=- ipv6-espectador=- tempo=20000ms',
  ]);
  assert.equal(c.timers.size, 0);
});

test('offer do transmissor e answer do espectador dão sinais-completos', () => {
  const c = clock();
  c.log.requested({ linkId: 'L1', viewer: app('p7', null), sharer: app('p3') });
  c.advance(120);
  c.log.signal({ type: 'offer', linkId: 'L1', fromId: 'p3', sdp: 'v=0' });
  c.advance(10);
  c.log.signal({ type: 'offer', linkId: 'L1', fromId: 'p3', sdp: 'v=0' });
  c.advance(20);
  c.log.signal({ type: 'answer', linkId: 'L1', fromId: 'p7', sdp: 'v=0' });
  c.log.ended('p7', 'p3');
  assert.equal(c.lines.length, 1);
  assert.match(c.lines[0], / etapa=sinais-completos /);
  assert.match(c.lines[0], / offer=\+120ms answer=\+150ms /);
  assert.match(c.lines[0], / encerrou=espectador$/);
});

test('offer sem answer fica como sem-answer', () => {
  const c = clock();
  c.log.requested({ linkId: 'L1', viewer: site('p7'), sharer: app('p3') });
  c.log.signal({ type: 'offer', linkId: 'L1', fromId: 'p3', sdp: 'v=0' });
  c.advance(20_000);
  assert.match(c.lines[0], / etapa=sem-answer pedidos=1 offer=\+0ms answer=- /);
});

test('answer só do espectador conta e offer vinda do espectador é ignorada', () => {
  const c = clock();
  c.log.requested({ linkId: 'L1', viewer: site('p7'), sharer: app('p3') });
  c.log.signal({ type: 'offer', linkId: 'L1', fromId: 'p7', sdp: 'v=0' });
  c.log.signal({ type: 'answer', linkId: 'L1', fromId: 'p3', sdp: 'v=0' });
  c.advance(20_000);
  assert.match(c.lines[0], / etapa=sem-offer pedidos=1 offer=- answer=- /);
});

test('rotas vêm dos candidates e só das linhas a=candidate do SDP', () => {
  const c = clock();
  c.log.requested({ linkId: 'L1', viewer: site('p7'), sharer: app('p3') });
  c.log.signal({
    type: 'offer',
    linkId: 'L1',
    fromId: 'p3',
    sdp: 'o=- typ host\r\na=ice-ufrag:typ host\r\na=candidate:1 1 udp 2 9.9.9.9 9 typ srflx raddr 0.0.0.0\r\n',
    candidate: { candidate: 'candidate:2 1 udp 3 8.8.8.8 8 typ relay raddr 0.0.0.0' },
  });
  c.log.signal({
    type: 'answer',
    linkId: 'L1',
    fromId: 'p7',
    sdp: { sdp: 'a=candidate:4 1 udp 5 10.0.0.2 5 typ host' },
    candidate: 'candidate:6 1 udp 7 7.7.7.7 7 typ prflx',
  });
  c.advance(20_000);
  assert.match(c.lines[0], / rotas-transmissor=srflx,relay rotas-espectador=host,prflx ipv6-transmissor=nao ipv6-espectador=- tempo=/);
});

test('pedido repetido não reinicia o timer nem zera as etapas', () => {
  const c = clock();
  c.log.requested({ linkId: 'L1', viewer: site('p7'), sharer: app('p3') });
  c.advance(100);
  c.log.signal({ type: 'offer', linkId: 'L1', fromId: 'p3', sdp: 'v=0' });
  c.advance(9_900);
  c.log.requested({ linkId: 'L2', viewer: site('p7'), sharer: app('p3') });
  assert.equal(c.lines.length, 0);
  c.advance(10_000);
  assert.equal(c.lines.length, 1);
  assert.match(c.lines[0], / pedidos=2 offer=\+100ms answer=- .* tempo=20000ms$/);
});

test('pedido repetido associa o novo linkId à mesma tentativa', () => {
  const c = clock();
  c.log.requested({ linkId: 'L1', viewer: site('p7'), sharer: app('p3') });
  c.log.requested({ linkId: 'L2', viewer: site('p7'), sharer: app('p3') });
  c.log.signal({ type: 'offer', linkId: 'L2', fromId: 'p3', sdp: 'v=0' });
  c.advance(20_000);
  assert.match(c.lines[0], / pedidos=2 offer=\+0ms /);
});

test('guarda no máximo 8 linkIds: o mais antigo deixa de valer', () => {
  const c = clock();
  for (let i = 0; i < 9; i += 1) {
    c.log.requested({ linkId: `L${i}`, viewer: site('p7'), sharer: app('p3') });
  }
  c.log.signal({ type: 'offer', linkId: 'L0', fromId: 'p3', sdp: 'v=0' });
  c.log.signal({ type: 'offer', linkId: 'L8', fromId: 'p3', sdp: 'v=0' });
  c.advance(20_000);
  assert.match(c.lines[0], / pedidos=9 offer=\+0ms /);
});

test('ended do espectador conclui só o par pedido', () => {
  const c = clock();
  c.log.requested({ linkId: 'A', viewer: site('p7'), sharer: app('p3') });
  c.log.requested({ linkId: 'B', viewer: site('p7'), sharer: app('p9') });
  c.log.ended('p7', 'p9');
  assert.equal(c.lines.length, 1);
  assert.match(c.lines[0], /transmissor=p9\(app 0\.1\.42\) .* encerrou=espectador$/);
  c.advance(20_000);
  assert.equal(c.lines.length, 2);
  assert.match(c.lines[1], /transmissor=p3\(app 0\.1\.42\) .* tempo=20000ms$/);
});

test('ended sem sharerId, pelo transmissor, conclui com encerrou=transmissor', () => {
  const c = clock();
  c.log.requested({ linkId: 'A', viewer: site('p7'), sharer: app('p3') });
  c.log.ended('p3');
  assert.equal(c.lines.length, 1);
  assert.match(c.lines[0], / encerrou=transmissor$/);
  assert.equal(c.timers.size, 0);
});

test('transmissor que para não encerra a tentativa em que ele assiste', () => {
  const c = clock();
  c.log.requested({ linkId: 'A', viewer: site('p7'), sharer: app('p3') });
  c.log.requested({ linkId: 'B', viewer: app('p3'), sharer: app('p9') });
  c.log.sharerStopped('p3');
  assert.equal(c.lines.length, 1);
  assert.match(c.lines[0], /espectador=p7\(site\) transmissor=p3\(app 0\.1\.42\) .* encerrou=transmissor$/);
  c.log.ended('p3', 'p9');
  assert.equal(c.lines.length, 2);
  assert.match(c.lines[1], /espectador=p3\(app 0\.1\.42\) .* encerrou=espectador$/);
});

test('linkId desconhecido é ignorado em silêncio', () => {
  const c = clock();
  c.log.requested({ linkId: 'L1', viewer: site('p7'), sharer: app('p3') });
  assert.doesNotThrow(() => c.log.signal({ type: 'offer', linkId: 'nao-existe', fromId: 'p3', sdp: 'v=0' }));
  c.advance(20_000);
  assert.match(c.lines[0], / offer=- /);
});

test('sinal sem linkId conhecido vale pelo par, mesmo quando um assiste ao outro', () => {
  const c = clock();
  c.log.requested({ linkId: 'A', viewer: app('p7'), sharer: app('p3') });
  c.log.requested({ linkId: 'B', viewer: app('p3'), sharer: app('p7') });
  c.log.signal({ type: 'offer', fromId: 'p3', toId: 'p7', sdp: 'v=0' });
  c.log.signal({ type: 'ice-candidate', linkId: 'outro', fromId: 'p3', toId: 'p7', linkRole: 'receiver', candidate: 'candidate:1 1 udp 1 1.1.1.1 1 typ srflx' });
  c.log.signal({ type: 'ice-candidate', fromId: 'p7', toId: 'p3', linkRole: 'sender', candidate: 'candidate:1 1 udp 1 1.1.1.1 1 typ relay' });
  c.log.signal({ type: 'ice-candidate', fromId: 'p7', toId: 'p3', candidate: 'candidate:1 1 udp 1 1.1.1.1 1 typ host' });
  c.log.signal({ type: 'answer', fromId: 'p7', toId: 'p3', sdp: 'v=0' });
  c.advance(20_000);
  assert.match(c.lines[0], /espectador=p7\(app 0\.1\.42\) .* etapa=sinais-completos .* rotas-transmissor=srflx rotas-espectador=relay /);
  assert.match(c.lines[1], /espectador=p3\(app 0\.1\.42\) .* etapa=sem-offer .* rotas-transmissor=- rotas-espectador=- /);
});

test('offer antes do pedido abre a tentativa e o pedido seguinte entra nela', () => {
  const c = clock();
  c.log.offered({ linkId: '', viewer: app('p7'), sharer: app('p3') });
  c.log.signal({ type: 'offer', fromId: 'p3', toId: 'p7', sdp: 'v=0' });
  c.advance(130);
  c.log.signal({ type: 'answer', fromId: 'p7', toId: 'p3', sdp: 'v=0' });
  c.log.requested({ linkId: 'A', viewer: app('p7'), sharer: app('p3') });
  c.advance(20_000);
  assert.equal(c.lines.length, 1);
  assert.match(c.lines[0], / etapa=sinais-completos pedidos=1 offer=\+0ms answer=\+130ms /);
});

test('maxOpen ignora as tentativas novas além do limite', () => {
  const c = clock({ maxOpen: 2 });
  c.log.requested({ linkId: 'A', viewer: site('p1'), sharer: app('p3') });
  c.log.requested({ linkId: 'B', viewer: site('p2'), sharer: app('p3') });
  c.log.requested({ linkId: 'C', viewer: site('p4'), sharer: app('p3') });
  c.log.requested({ linkId: 'D', viewer: site('p1'), sharer: app('p3') });
  c.log.signal({ type: 'offer', linkId: 'C', fromId: 'p3', sdp: 'v=0' });
  c.advance(20_000);
  assert.equal(c.lines.length, 2);
  assert.ok(c.lines.every((line) => !line.includes('espectador=p4')));
  assert.match(c.lines[0], /espectador=p1\(site\) .* pedidos=2 /);
});

test('aviso ok com tentativa aberta fecha a linha com o sufixo de imagem', () => {
  const c = clock();
  c.log.requested({ linkId: 'L1', viewer: app('p7', null), sharer: app('p3') });
  c.log.reported({ viewer: app('p7', null), sharer: app('p3'), outcome: 'video', elapsedMs: 2300, ice: 'connected', localRoute: 'host', remoteRoute: 'srflx', viaRelayPeer: false });
  assert.deepEqual(c.lines, [
    '[conexao] espectador=p7(app) transmissor=p3(app 0.1.42) etapa=sem-offer pedidos=1 offer=- answer=- rotas-transmissor=- rotas-espectador=- ipv6-transmissor=- ipv6-espectador=- tempo=0ms video=ok rota=host/srflx ice=connected imagem=2300ms',
  ]);
  assert.equal(c.timers.size, 0);
});

test('aviso sem vídeo com repasse fecha a tentativa com esperou e via=repasse', () => {
  const c = clock();
  c.log.requested({ linkId: 'L1', viewer: site('p7'), sharer: app('p3') });
  c.advance(15_000);
  c.log.reported({ viewer: site('p7'), sharer: app('p3'), outcome: 'sem-video', elapsedMs: 15000, ice: 'checking', localRoute: null, remoteRoute: null, viaRelayPeer: true });
  assert.equal(c.lines.length, 1);
  assert.equal(
    c.lines[0],
    '[conexao] espectador=p7(site) transmissor=p3(app 0.1.42) etapa=sem-offer pedidos=1 offer=- answer=- rotas-transmissor=- rotas-espectador=- ipv6-transmissor=- ipv6-espectador=- tempo=15000ms video=nao rota=-/- ice=checking esperou=15000ms via=repasse',
  );
});

test('aviso que chega depois de a tentativa fechar vira linha aviso-tardio', () => {
  const c = clock();
  c.log.requested({ linkId: 'L1', viewer: site('p7'), sharer: app('p3') });
  c.advance(20_000);
  c.log.reported({ viewer: site('p7'), sharer: app('p3'), outcome: 'sem-video', elapsedMs: 15000, ice: 'failed', localRoute: 'relay', remoteRoute: 'relay', viaRelayPeer: true });
  assert.equal(c.lines.length, 2);
  assert.equal(
    c.lines[1],
    '[conexao] espectador=p7(site) transmissor=p3(app 0.1.42) etapa=aviso-tardio video=nao rota=relay/relay ice=failed esperou=15000ms via=repasse',
  );
});

test('falhar, reconectar e abrir antes de 10 s registra os dois avisos', () => {
  const c = clock();
  const par = { viewer: app('p7'), sharer: app('p3') };
  c.log.requested({ linkId: 'L1', ...par });
  c.log.reported({ ...par, outcome: 'sem-video', elapsedMs: 15_000, ice: 'checking' });
  c.log.requested({ linkId: 'L2', ...par });
  c.advance(2_000);
  c.log.reported({ ...par, outcome: 'video', elapsedMs: 2_000, ice: 'connected', localRoute: 'relay', remoteRoute: 'srflx' });
  assert.equal(c.lines.length, 2);
  assert.match(c.lines[0], /video=nao/);
  assert.match(c.lines[1], /video=ok rota=relay\/srflx/);
});

test('no máximo um aviso por par a cada 10 s', () => {
  const c = clock();
  const aviso = { viewer: site('p7'), sharer: app('p3'), outcome: 'video', elapsedMs: 100 };
  c.log.reported(aviso);
  c.advance(5_000);
  c.log.reported(aviso);
  assert.equal(c.lines.length, 1);
  c.advance(5_000);
  c.log.reported(aviso);
  assert.equal(c.lines.length, 2);
});

test('o controle de avisos respeita o teto e limpa os vencidos', () => {
  const c = clock({ maxOpen: 2 });
  c.log.reported({ viewer: site('p1'), sharer: app('p3'), outcome: 'video', elapsedMs: 1 });
  c.log.reported({ viewer: site('p2'), sharer: app('p3'), outcome: 'video', elapsedMs: 1 });
  c.log.reported({ viewer: site('p4'), sharer: app('p3'), outcome: 'video', elapsedMs: 1 });
  assert.equal(c.lines.length, 2);
  assert.ok(c.lines.every((line) => !line.includes('espectador=p4')));
  c.advance(10_000);
  c.log.reported({ viewer: site('p5'), sharer: app('p3'), outcome: 'video', elapsedMs: 1 });
  assert.equal(c.lines.length, 3);
  assert.match(c.lines[2], /espectador=p5\(site\) .* etapa=aviso-tardio /);
});

test('valores inválidos ou maliciosos viram - e nunca chegam ao log', () => {
  const c = clock();
  c.log.requested({ linkId: 'L1', viewer: app('p7', null), sharer: app('p3') });
  c.log.reported({
    viewer: app('p7', null),
    sharer: app('p3'),
    outcome: 'video',
    elapsedMs: 'x',
    ice: 'connected\nIP 10.0.0.1 porta 5000',
    localRoute: { ip: '10.0.0.1' },
    remoteRoute: 'srflx typ host 203.0.113.9',
    viaRelayPeer: 'true',
  });
  assert.equal(c.lines.length, 1);
  assert.equal(
    c.lines[0],
    '[conexao] espectador=p7(app) transmissor=p3(app 0.1.42) etapa=sem-offer pedidos=1 offer=- answer=- rotas-transmissor=- rotas-espectador=- ipv6-transmissor=- ipv6-espectador=- tempo=0ms video=ok rota=-/- ice=- imagem=-',
  );
  assert.ok(!c.lines[0].includes('10.0.0.1') && !c.lines[0].includes('203.0.113.9') && !c.lines[0].includes('via='));
});

test('outcome fora da lista, id que não é texto e elapsed fora do limite', () => {
  const c = clock();
  c.log.reported({ viewer: site('p7'), sharer: app('p3'), outcome: 'ok', elapsedMs: 1 });
  c.log.reported({ viewer: { id: { x: 1 } }, sharer: app('p3'), outcome: 'video', elapsedMs: 1 });
  assert.equal(c.lines.length, 0);
  c.log.reported({ viewer: site('p8'), sharer: app('p3'), outcome: 'sem-video', elapsedMs: 999_999 });
  assert.match(c.lines[0], / esperou=60000ms$/);
  assert.equal(c.lines.length, 1);
});

test('entrada malformada nunca lança erro', () => {
  const c = clock();
  const ruins = [null, undefined, 'texto', 42, [], {}, { candidate: 42, sdp: [] }];
  for (const ruim of ruins) {
    assert.doesNotThrow(() => c.log.requested(ruim));
    assert.doesNotThrow(() => c.log.signal(ruim));
    assert.doesNotThrow(() => c.log.ended(ruim));
    assert.doesNotThrow(() => c.log.sharerStopped(ruim));
  }
  c.log.requested({ linkId: 'L1', viewer: site('p7'), sharer: app('p3') });
  assert.doesNotThrow(() => c.log.signal({ type: 'offer', linkId: 'L1', fromId: 'p3', candidate: 42, sdp: [] }));
  c.advance(20_000);
  assert.equal(c.lines.length, 1);
});

test('a linha não contém IP, linkId nem SDP, e versão sem v', () => {
  const c = clock();
  c.log.requested({ linkId: 'segredo-123', viewer: { id: 'p7', kind: 'app', version: 'v0.1.42' }, sharer: site('p3') });
  c.log.signal({ type: 'offer', linkId: 'segredo-123', fromId: 'p3', sdp: 'a=candidate:1 1 udp 1 201.2.3.4 5 typ host' });
  c.advance(20_000);
  const [line] = c.lines;
  assert.ok(!line.includes('segredo-123'));
  assert.ok(!/\d+\.\d+\.\d+\.\d+/.test(line.replace(/ 0\.1\.42/, '')));
  assert.match(line, /espectador=p7\(app 0\.1\.42\)/);
  assert.match(line, /transmissor=p3\(site\)/);
});

test('versão ausente aparece só como (app) ou (site)', () => {
  const c = clock();
  c.log.requested({ linkId: 'L1', viewer: { id: 'p7', kind: 'app', version: 'x' }, sharer: { id: 'p3', kind: 'site' } });
  c.advance(20_000);
  assert.match(c.lines[0], /espectador=p7\(app\) transmissor=p3\(site\) /);
});

test('nada é escrito duas vezes', () => {
  const c = clock();
  c.log.requested({ linkId: 'L1', viewer: site('p7'), sharer: app('p3') });
  c.log.ended('p7', 'p3');
  c.log.ended('p7');
  c.log.sharerStopped('p3');
  c.advance(20_000);
  c.log.signal({ type: 'answer', linkId: 'L1', fromId: 'p7', sdp: 'v=0' });
  assert.equal(c.lines.length, 1);
  assert.equal(c.timers.size, 0);
});

// Servidor de verdade: a linha sai no stdout e nunca traz IP nem linkId.
const PORT = 20_000 + Math.floor(Math.random() * 20_000);
let server;
let saida = '';

before(async () => {
  server = spawn(process.execPath, [fileURLToPath(new URL('./index.mjs', import.meta.url))], {
    env: { ...process.env, PORT: String(PORT), DATABASE_URL: '', DISCORD_CLIENT_ID: '', DISCORD_BOT_TOKEN: '', RELAY_TREE: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (data) => { saida += data.toString(); });
  server.stderr.on('data', () => {});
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
  const next = (type) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => { waiting.delete(check); reject(new Error(`sem ${type}`)); }, SOON);
    const check = () => {
      const index = inbox.findIndex((msg) => msg.type === type);
      if (index < 0) return;
      clearTimeout(timer);
      waiting.delete(check);
      resolve(inbox.splice(index, 1)[0]);
    };
    waiting.add(check);
    check();
  });
  return { ws, next, send: (msg) => ws.send(JSON.stringify(msg)) };
}

async function linhaNoStdout(trecho) {
  for (let i = 0; i < 100; i += 1) {
    const achada = saida.split('\n').find((linha) => linha.includes(trecho));
    if (achada) return achada;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`sem linha com ${trecho}`);
}

// ---------- IPv6 no log (issue #94): só os booleanos entram na linha ----------

test('IPv6 global do espectador vira sim e o endereço não entra na linha', () => {
  const c = clock();
  c.log.requested({ linkId: 'L1', viewer: site('p7'), sharer: app('p3') });
  c.log.signal({ type: 'answer', linkId: 'L1', fromId: 'p7', candidate: 'candidate:1 1 udp 2 2001:db8::1 9 typ srflx raddr 0.0.0.0' });
  c.advance(20_000);
  assert.match(c.lines[0], / rotas-espectador=srflx ipv6-transmissor=- ipv6-espectador=sim tempo=20000ms$/);
  assert.ok(!c.lines[0].includes('2001:db8'));
});

test('IPv6 global em linha a=candidate do SDP também conta', () => {
  const c = clock();
  c.log.requested({ linkId: 'L1', viewer: site('p7'), sharer: app('p3') });
  c.log.signal({ type: 'offer', linkId: 'L1', fromId: 'p3', sdp: 'v=0\r\na=candidate:1 1 udp 2 2001:db8::2 9 typ host\r\n' });
  c.advance(20_000);
  assert.match(c.lines[0], / ipv6-transmissor=sim ipv6-espectador=- tempo=/);
});

test('só srflx IPv4 dá nao', () => {
  const c = clock();
  c.log.requested({ linkId: 'L1', viewer: site('p7'), sharer: app('p3') });
  c.log.signal({ type: 'offer', linkId: 'L1', fromId: 'p3', candidate: 'candidate:1 1 udp 2 203.0.113.7 9 typ srflx raddr 0.0.0.0' });
  c.advance(20_000);
  assert.match(c.lines[0], / ipv6-transmissor=nao ipv6-espectador=- tempo=/);
});

test('só mDNS dá -', () => {
  const c = clock();
  c.log.requested({ linkId: 'L1', viewer: site('p7'), sharer: app('p3') });
  c.log.signal({ type: 'offer', linkId: 'L1', fromId: 'p3', candidate: 'candidate:1 1 udp 2 abc-123.local 9 typ host' });
  c.log.signal({ type: 'answer', linkId: 'L1', fromId: 'p7', candidate: 'candidate:2 1 udp 2 def-456.local 9 typ host' });
  c.advance(20_000);
  assert.match(c.lines[0], / ipv6-transmissor=- ipv6-espectador=- tempo=/);
});

test('relay IPv6 não conta, nem raddr', () => {
  const c = clock();
  c.log.requested({ linkId: 'L1', viewer: site('p7'), sharer: app('p3') });
  c.log.signal({ type: 'offer', linkId: 'L1', fromId: 'p3', candidate: 'candidate:1 1 udp 2 2001:db8::3 9 typ relay raddr 2001:db8::4 rport 9' });
  c.advance(20_000);
  assert.match(c.lines[0], / ipv6-transmissor=- ipv6-espectador=- tempo=/);
});

test('Teredo, 6to4, fe80 e fd00 não contam como IPv6 global', () => {
  const c = clock();
  c.log.requested({ linkId: 'L1', viewer: site('p7'), sharer: app('p3') });
  c.log.signal({
    type: 'offer',
    linkId: 'L1',
    fromId: 'p3',
    sdp: [
      'a=candidate:1 1 udp 2 2001:0:4136:e378:8000:63bf:3fff:fdd2 9 typ host',
      'a=candidate:2 1 udp 2 2001:0000::5 9 typ host',
      'a=candidate:3 1 udp 2 2001::7 9 typ srflx',
      'a=candidate:4 1 udp 2 2002:cb00:7101::1 9 typ host',
      'a=candidate:5 1 udp 2 fe80::1 9 typ host',
      'a=candidate:6 1 udp 2 fd00::1 9 typ host',
    ].join('\r\n'),
  });
  c.advance(20_000);
  assert.match(c.lines[0], / ipv6-transmissor=- ipv6-espectador=- tempo=/);
});

test('sim não volta a nao', () => {
  const c = clock();
  c.log.requested({ linkId: 'L1', viewer: site('p7'), sharer: app('p3') });
  c.log.signal({ type: 'offer', linkId: 'L1', fromId: 'p3', candidate: 'candidate:1 1 udp 2 2001:db8::1 9 typ host' });
  c.log.signal({ type: 'offer', linkId: 'L1', fromId: 'p3', candidate: 'candidate:2 1 udp 2 203.0.113.7 9 typ srflx' });
  c.advance(20_000);
  assert.match(c.lines[0], / ipv6-transmissor=sim ipv6-espectador=- tempo=/);
});

test('cada lado vale só pelos próprios candidatos', () => {
  const c = clock();
  c.log.requested({ linkId: 'L1', viewer: site('p7'), sharer: app('p3') });
  c.log.signal({ type: 'offer', linkId: 'L1', fromId: 'p3', candidate: 'candidate:1 1 udp 2 203.0.113.7 9 typ srflx raddr 0.0.0.0' });
  c.log.signal({ type: 'answer', linkId: 'L1', fromId: 'p7', candidate: 'candidate:2 1 udp 2 2001:db8::5 9 typ host' });
  c.advance(20_000);
  assert.match(c.lines[0], / ipv6-transmissor=nao ipv6-espectador=sim tempo=/);
});

test('candidato malformado não lança erro e não muda o valor', () => {
  const c = clock();
  c.log.requested({ linkId: 'L1', viewer: site('p7'), sharer: app('p3') });
  assert.doesNotThrow(() => {
    c.log.signal({ type: 'offer', linkId: 'L1', fromId: 'p3', candidate: 42 });
    c.log.signal({ type: 'offer', linkId: 'L1', fromId: 'p3', candidate: { candidate: null } });
    c.log.signal({ type: 'offer', linkId: 'L1', fromId: 'p3', sdp: { sdp: 7 } });
    c.log.signal({ type: 'offer', linkId: 'L1', fromId: 'p3', sdp: 'a=candidate:' });
    c.log.signal({ type: 'answer', linkId: 'L1', fromId: 'p7', candidate: 'candidate:1 1 udp 2 ::1' });
  });
  c.advance(20_000);
  assert.match(c.lines[0], / ipv6-transmissor=- ipv6-espectador=- tempo=/);
});

test('pedido, offer e answer de verdade viram uma linha com sinais-completos', async () => {
  const host = await connect();
  const viewer = await connect();
  try {
    host.send({ type: 'create-room', nickname: 'host', isDesktop: true, clientType: 'desktop', clientVersion: '99.0.0' });
    const { code, peerId: hostId } = await host.next('room-created');
    host.send({ type: 'start-sharing', transmissionId: 't1' });
    viewer.send({ type: 'join-room', code, nickname: 'web' });
    const viewerId = (await viewer.next('room-joined')).peerId;

    viewer.send({ type: 'request-stream', sharerId: hostId });
    const { linkId } = await host.next('stream-requested');
    host.send({ type: 'offer', to: viewerId, linkId, sdp: 'v=0\r\na=candidate:1 1 udp 2 1.2.3.4 5000 typ host\r\n' });
    await viewer.next('offer');
    viewer.send({ type: 'answer', to: hostId, linkId, sdp: 'v=0\r\na=candidate:2 1 udp 2 5.6.7.8 6000 typ host\r\n' });
    await host.next('answer');
    viewer.send({ type: 'stop-watching', sharerId: hostId });

    const linha = await linhaNoStdout('[conexao]');
    assert.match(linha, /^\[conexao\] espectador=\S+\(site\) transmissor=\S+\(app 99\.0\.0\) etapa=sinais-completos pedidos=1 offer=\+\d+ms answer=\+\d+ms rotas-transmissor=host rotas-espectador=host ipv6-transmissor=\S+ ipv6-espectador=\S+ tempo=\d+ms encerrou=espectador$/);
    assert.ok(!linha.includes(linkId));
    assert.ok(!linha.includes('1.2.3.4'));
    assert.ok(!linha.includes('5.6.7.8'));
  } finally {
    host.ws.close();
    viewer.ws.close();
  }
});

// ---------- rota medida de novo 15 s depois da imagem ----------

test('routeLater escreve uma linha independente com a rota medida de novo', () => {
  const c = clock();
  c.log.routeLater({ viewer: site('p7'), sharer: app('p3'), localRoute: 'host', remoteRoute: 'relay', viaRelayPeer: false });
  assert.deepEqual(c.lines, [
    '[conexao] espectador=p7(site) transmissor=p3(app 0.1.42) etapa=rota-depois rota-depois=host/relay',
  ]);
});

test('routeLater marca via=repasse quando o espectador chegou por outro espectador', () => {
  const c = clock();
  c.log.routeLater({ viewer: site('p7'), sharer: app('p3'), localRoute: 'srflx', remoteRoute: 'host', viaRelayPeer: true });
  assert.match(c.lines[0], / rota-depois=srflx\/host via=repasse$/);
});

test('routeLater usa só a lista fechada: valor estranho vira -', () => {
  const c = clock();
  c.log.routeLater({ viewer: site('p7'), sharer: app('p3'), localRoute: 'banana', remoteRoute: 'srflx', viaRelayPeer: false });
  c.log.routeLater({ viewer: site('p8'), sharer: app('p3'), localRoute: null, remoteRoute: undefined, viaRelayPeer: false });
  assert.match(c.lines[0], / rota-depois=-\/srflx$/);
  assert.match(c.lines[1], / rota-depois=-\/-$/);
});

test('routeLater escreve no máximo uma linha por par a cada 10 s', () => {
  const c = clock();
  const input = { viewer: site('p7'), sharer: app('p3'), localRoute: 'host', remoteRoute: 'host', viaRelayPeer: false };
  c.log.routeLater(input);
  c.advance(1_000);
  c.log.routeLater(input);
  assert.equal(c.lines.length, 1);
  c.advance(10_000);
  c.log.routeLater(input);
  assert.equal(c.lines.length, 2);
});

test('routeLater não fecha a tentativa aberta do mesmo par', () => {
  const c = clock();
  c.log.requested({ linkId: 'L1', viewer: site('p7'), sharer: app('p3') });
  c.log.routeLater({ viewer: site('p7'), sharer: app('p3'), localRoute: 'host', remoteRoute: 'host', viaRelayPeer: false });
  assert.equal(c.lines.length, 1);
  c.advance(20_000);
  assert.equal(c.lines.length, 2);
  assert.match(c.lines[0], /etapa=rota-depois/);
  assert.match(c.lines[1], /etapa=sem-offer /);
});

test('routeLater ignora ids inválidos e entrada vazia sem lançar erro', () => {
  const c = clock();
  assert.doesNotThrow(() => {
    c.log.routeLater({ viewer: { id: '' }, sharer: app('p3'), localRoute: 'host', remoteRoute: 'host' });
    c.log.routeLater({ sharer: app('p3'), localRoute: 'host', remoteRoute: 'host' });
    c.log.routeLater(undefined);
  });
  assert.equal(c.lines.length, 0);
});

test('o teto de pares de routeLater não bloqueia os avisos de resultado', () => {
  const c = clock({ maxOpen: 1 });
  c.log.routeLater({ viewer: site('p7'), sharer: app('p3'), localRoute: 'host', remoteRoute: 'host', viaRelayPeer: false });
  c.log.routeLater({ viewer: site('p8'), sharer: app('p3'), localRoute: 'host', remoteRoute: 'host', viaRelayPeer: false });
  assert.equal(c.lines.length, 1);
  c.log.reported({ viewer: site('p9'), sharer: app('p3'), outcome: 'sem-video', localRoute: 'host', remoteRoute: 'host', ice: 'checking', elapsedMs: 15000 });
  assert.equal(c.lines.length, 2);
  assert.match(c.lines[1], /espectador=p9\(site\) .* etapa=aviso-tardio /);
});

test('watch-route pelo WebSocket vira linha rota-depois no diário', async () => {
  const host = await connect();
  const viewer = await connect();
  try {
    host.send({ type: 'create-room', nickname: 'host', isDesktop: true, clientType: 'desktop', clientVersion: '99.0.0' });
    const { code, peerId: hostId } = await host.next('room-created');
    host.send({ type: 'start-sharing', transmissionId: 't2' });
    viewer.send({ type: 'join-room', code, nickname: 'web' });
    await viewer.next('room-joined');
    viewer.send({ type: 'watch-route', sharerId: hostId, localRoute: 'host', remoteRoute: 'relay', viaRelayPeer: false });
    const linha = await linhaNoStdout('etapa=rota-depois');
    assert.match(linha, /^\[conexao\] espectador=\S+\(site\) transmissor=\S+\(app 99\.0\.0\) etapa=rota-depois rota-depois=host\/relay$/);
  } finally {
    host.ws.close();
    viewer.ws.close();
  }
});
