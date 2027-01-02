import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createBackend } from '../backend.mjs';

class FakeStdin extends EventEmitter {
  constructor() {
    super();
    this.chunks = [];
    this.ended = false;
  }
  write(data) {
    this.chunks.push(data);
    return true;
  }
  end() {
    this.ended = true;
  }
}

function fakeChild() {
  const child = new EventEmitter();
  child.stdin = new FakeStdin();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.killed = false;
  child.kill = () => {
    child.killed = true;
    child.emit('exit', null, 'SIGTERM');
  };
  return child;
}

function setup(options = {}) {
  const child = fakeChild();
  let spawns = 0;
  const backend = createBackend({
    binaryPath: '/falso/backend',
    spawnImpl: () => { spawns += 1; return child; },
    stderr: { write() {} },
    ...options,
  });
  backend.start();
  return { backend, child, spawns: () => spawns };
}

function lines(child) {
  return child.stdin.chunks.join('').split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

function send(child, message) {
  child.stdout.write(`@telinha ${JSON.stringify(message)}\n`);
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test('fila antes do ready e resposta em ordem', async () => {
  const { backend, child } = setup();
  const first = backend.invoke('a', { x: 1 });
  const second = backend.invoke('b', { y: 2 });
  await tick();
  assert.equal(child.stdin.chunks.length, 0);

  send(child, { type: 'ready' });
  const sent = lines(child);
  assert.deepEqual(sent.map((m) => m.cmd), ['a', 'b']);
  assert.equal(sent[0].id, 1);

  send(child, { type: 'response', id: 1, ok: true, value: { r: 1 } });
  send(child, { type: 'response', id: 2, ok: true, value: { r: 2 } });
  assert.deepEqual(await first, { r: 1 });
  assert.deepEqual(await second, { r: 2 });
});

test('respostas fora de ordem, erro e bytes', async () => {
  const { backend, child } = setup();
  send(child, { type: 'ready' });
  const one = backend.invoke('um');
  const two = backend.invoke('dois');
  const three = backend.invoke('tres');
  const four = backend.invoke('quatro');
  const [a, b, c, d] = lines(child);

  send(child, { type: 'response', id: d.id, ok: true, value: { $bytes: Buffer.from('oi').toString('base64') } });
  send(child, { type: 'response', id: b.id, ok: false, error: 'deu ruim' });
  send(child, { type: 'response', id: c.id, ok: true, value: null });
  send(child, { type: 'response', id: a.id, ok: true, value: 42 });

  assert.equal(await one, 42);
  await assert.rejects(two, /deu ruim/);
  assert.equal(await three, null);
  const bytes = await four;
  assert.ok(bytes instanceof ArrayBuffer);
  assert.equal(Buffer.from(bytes).toString(), 'oi');
});

test('ignora linha sem prefixo e linha partida em pedaços', async () => {
  const { backend, child } = setup();
  send(child, { type: 'ready' });
  const pending = backend.invoke('partido');
  const [msg] = lines(child);
  const body = `@telinha ${JSON.stringify({ type: 'response', id: msg.id, ok: true, value: 'inteiro' })}\n`;
  child.stdout.write('barulho qualquer\n');
  child.stdout.write(body.slice(0, 17));
  await tick();
  child.stdout.write(body.slice(17, 31));
  await tick();
  child.stdout.write(body.slice(31));
  assert.equal(await pending, 'inteiro');
});

test('eventos convertem payload e chegam ao callback', () => {
  const child = fakeChild();
  const events = [];
  const backend = createBackend({
    binaryPath: '/falso/backend',
    spawnImpl: () => child,
    stderr: { write() {} },
    onEvent: (name, payload) => events.push([name, payload]),
  });
  backend.start();
  send(child, { type: 'event', event: 'telinha-x', payload: { valor: 3 } });
  assert.deepEqual(events, [['telinha-x', { valor: 3 }]]);
});

test('morte do filho rejeita pendentes e não reinicia', async () => {
  const { backend, child, spawns } = setup();
  send(child, { type: 'ready' });
  const pending = backend.invoke('lento');
  await tick();
  child.emit('exit', 1, null);
  await assert.rejects(pending, /encerrou inesperadamente/);
  await assert.rejects(backend.invoke('depois'), /não está disponível/);
  assert.equal(spawns(), 1);
});

test('shutdown fecha stdin e mata depois do prazo', async () => {
  const child = fakeChild();
  const backend = createBackend({
    binaryPath: '/falso/backend',
    spawnImpl: () => child,
    shutdownTimeoutMs: 25,
    stderr: { write() {} },
  });
  backend.start();
  send(child, { type: 'ready' });
  const pending = backend.invoke('pendente');
  await tick();
  const rejection = assert.rejects(pending, /encerrado/);
  const closing = backend.shutdown();
  assert.equal(child.stdin.ended, true);
  await closing;
  assert.equal(child.killed, true);
  await rejection;
});

test('acento cortado entre dois blocos chega inteiro e o erro mantém o valor original', async () => {
  const { backend, child } = setup();
  backend.start();
  send(child, { type: 'ready' });
  const call = backend.invoke('falha');
  const bytes = Buffer.from('@telinha {"type":"response","id":1,"ok":false,"error":{"msg":"não"}}\n');
  const cut = bytes.indexOf(0xc3) + 1;
  child.stdout.emit('data', bytes.subarray(0, cut));
  child.stdout.emit('data', bytes.subarray(cut));
  await assert.rejects(call, (error) => error.commandError.msg === 'não');
});

test('filho que nunca fica pronto libera a fila; depois do fim nada fica pendurado', async () => {
  const { backend } = setup({ readyTimeoutMs: 20 });
  const keep = setTimeout(() => {}, 1000);
  await assert.rejects(backend.invoke('x'));
  clearTimeout(keep);
  const other = setup({ shutdownTimeoutMs: 20 });
  const end = other.backend.shutdown();
  await assert.rejects(other.backend.invoke('y'));
  await end;
});
