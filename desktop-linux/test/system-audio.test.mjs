import { EventEmitter } from 'node:events';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSystemAudio, descendantsOf, isCallApp, missingLinks, pairPorts, parsePpid, NODE_NAME } from '../system-audio.mjs';

// Exemplo de pw-dump reduzido: nó virtual, um app (Zen, processo 500), um Discord sem pid
// no nó (pid no cliente 92) e um programa sem pid conhecido.
const node = (id, name, cls, props = {}) => ({ id, type: 'PipeWire:Interface:Node', info: { props: { 'node.name': name, 'media.class': cls, ...props } } });
const port = (id, nodeId, direction, channel, extra = {}) => ({ id, type: 'PipeWire:Interface:Port', info: { props: { 'node.id': nodeId, 'port.direction': direction, 'audio.channel': channel, ...extra } } });
const DUMP = [
  node(10, NODE_NAME, 'Audio/Source/Virtual'),
  port(11, 10, 'in', 'FL'), port(12, 10, 'in', 'FR'),
  port(13, 10, 'out', 'FL', { 'port.monitor': true }), port(14, 10, 'out', 'FR', { 'port.monitor': true }),
  node(20, 'Zen', 'Stream/Output/Audio', { 'application.process.id': 500 }),
  port(21, 20, 'out', 'FL'), port(22, 20, 'out', 'FR'),
  node(30, 'Discord', 'Stream/Output/Audio', { 'client.id': 92 }),
  port(31, 30, 'out', 'MONO'),
  node(40, 'Spotify', 'Stream/Output/Audio', { 'application.process.id': 800 }),
  port(41, 40, 'out', 'FL'), port(42, 40, 'out', 'FR'),
  node(50, 'sem-pid', 'Stream/Output/Audio'),
  port(51, 50, 'out', 'FL'), port(52, 50, 'out', 'FR'),
  { id: 92, type: 'PipeWire:Interface:Client', info: { props: { 'application.process.id': 600 } } },
  { id: 60, type: 'PipeWire:Interface:Link', info: { 'output-port-id': 41, 'input-port-id': 11 } },
];

test('árvore do app inclui o pid principal e os filhos, netos incluídos', () => {
  const parents = new Map([[501, 500], [502, 501], [800, 1], [500, 1]]);
  assert.deepEqual([...descendantsOf(500, parents)].sort(), [500, 501, 502]);
});

test('lê o ppid de /proc mesmo com parênteses no nome do processo', () => {
  assert.equal(parsePpid('123 (electron (gpu)) S 77 123 123 0 -1 4194560'), 77);
});

test('o Discord usa o pid do cliente; o app fica de fora; o sem-pid também', () => {
  const own = new Set([500]);
  const { links, excluded } = missingLinks(DUMP, own);
  // Discord (mono) vai para FL e FR; Spotify FR->FR (o FL->FL já existe); Zen e sem-pid ficam de fora.
  assert.deepEqual(links, [[31, 11], [31, 12], [42, 12]]);
  assert.equal(excluded, 2);
});

test('ligação que já existe não é refeita', () => {
  const { links } = missingLinks(DUMP, new Set([500]));
  assert.ok(!links.some(([out, input]) => out === 41 && input === 11));
});

test('pares estéreo e mono', () => {
  const ins = { FL: 11, FR: 12 };
  assert.deepEqual(pairPorts([{ id: 1, channel: 'FL' }, { id: 2, channel: 'FR' }], ins), [[1, 11], [2, 12]]);
  assert.deepEqual(pairPorts([{ id: 3, channel: 'MONO' }], ins), [[3, 11], [3, 12]]);
});

test('som 5.1: cada lado no seu canal, centro nos dois e grave de fora', () => {
  const outs = ['FL', 'FR', 'FC', 'LFE', 'RL', 'RR'].map((channel, id) => ({ id, channel }));
  assert.deepEqual(pairPorts(outs, { FL: 11, FR: 12 }), [[0, 11], [1, 12], [2, 11], [2, 12], [4, 11], [5, 12]]);
});

function fakeAudio(dump) {
  const spawned = [];
  const spawnFn = (cmd) => {
    const child = Object.assign(new EventEmitter(), { stdin: Object.assign(new EventEmitter(), { write() {} }), stdout: new EventEmitter(), killed: false });
    child.kill = () => { child.killed = true; };
    spawned.push([cmd, child]);
    return child;
  };
  return { spawned, audio: createSystemAudio({ rootPid: 1, run: dump, spawnFn, readParents: () => new Map(), log() {} }) };
}
const READY = { stdout: JSON.stringify([node(10, NODE_NAME, 'Audio/Source/Virtual')]) };

test('pw-cli que caiu não deixa o monitor antigo para trás', async () => {
  const { spawned, audio } = fakeAudio(async () => READY);
  await audio.retain();
  spawned[0][1].emit('exit');
  assert.equal((await audio.retain()).ok, true);
  assert.deepEqual(spawned.map(([cmd, child]) => [cmd, child.killed]), [['pw-cli', false], ['pw-dump', true], ['pw-cli', false], ['pw-dump', false]]);
  audio.stop();
});

test('fechar durante a espera do nó não deixa nada vivo nem diz que deu certo', async () => {
  let answer;
  const { spawned, audio } = fakeAudio(() => new Promise((resolve) => { answer = resolve; }));
  const pending = audio.retain();
  await new Promise((resolve) => { setTimeout(resolve, 0); });
  audio.stop();
  answer(READY);
  assert.equal((await pending).ok, false);
  assert.deepEqual(spawned.map(([cmd, child]) => [cmd, child.killed]), [['pw-cli', true]]);
});

test('sem o nó virtual no dump, não há ligação', () => {
  assert.deepEqual(missingLinks(DUMP.slice(4), new Set()), { links: [], excluded: 0 });
});

test('duas capturas ao mesmo tempo usam um nó só, e ele sai com a última', async () => {
  const spawned = [];
  const spawnFn = (cmd) => {
    const child = Object.assign(new EventEmitter(), { stdin: Object.assign(new EventEmitter(), { write() {} }), stdout: new EventEmitter(), killed: false });
    child.kill = () => { child.killed = true; };
    spawned.push([cmd, child]);
    return child;
  };
  const node = { id: 1, type: 'PipeWire:Interface:Node', info: { props: { 'node.name': NODE_NAME } } };
  const audio = createSystemAudio({ rootPid: 1, run: async () => ({ stdout: JSON.stringify([node]) }), spawnFn, readParents: () => new Map(), log() {} });
  assert.equal((await audio.retain()).ok, true);
  assert.equal((await audio.retain()).ok, true);
  assert.deepEqual(spawned.map(([cmd]) => cmd), ['pw-cli', 'pw-dump']);
  audio.release();
  assert.equal(spawned[0][1].killed, false);
  audio.release();
  assert.ok(spawned.every(([, child]) => child.killed));
});

test('programa de conversa fica fora da live: nem pelo nó nem pelo cliente', () => {
  const stream = (props) => ({ info: { props } });
  const clients = new Map([[92, { 'application.process.binary': 'Discord' }]]);
  assert.equal(isCallApp(stream({ 'client.id': 92, 'application.name': 'WEBRTC VoiceEngine' }), clients), true);
  assert.equal(isCallApp(stream({ 'application.process.binary': 'discord-phoenix' }), clients), true);
  assert.equal(isCallApp(stream({ 'application.process.binary': 'spotify' }), clients), false);
});
