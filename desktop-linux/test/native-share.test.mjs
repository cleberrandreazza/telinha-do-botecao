import test from 'node:test';
import assert from 'node:assert/strict';
import { createNativeShare } from '../native-share.mjs';

function setup(ok = true) {
  const calls = [];
  const share = createNativeShare({
    retain: async () => { calls.push('retain'); return { ok }; },
    release: () => calls.push('release'),
  });
  const run = async (args) => { calls.push(args.captureAudio); return 'feito'; };
  return { calls, share, run };
}

test('o nó existe antes de a live começar e sai quando ela para', async () => {
  const { calls, share, run } = setup();
  assert.deepEqual(await share.handle('start_native_transmission', { captureAudio: true }, run), { missingAudio: false });
  await share.handle('stop_native_transmission', {}, run);
  share.ended();
  assert.deepEqual(calls, ['retain', true, undefined, 'release']);
});

test('sem o nó a live começa muda e a interface fica sabendo', async () => {
  const { calls, share, run } = setup(false);
  assert.deepEqual(await share.handle('start_native_transmission', { captureAudio: true }, run), { missingAudio: true });
  assert.deepEqual(calls, ['retain', false]);
});

test('sem áudio pedido o nó nem é criado', async () => {
  const { calls, share, run } = setup();
  await share.handle('start_native_transmission', { captureAudio: false }, run);
  assert.deepEqual(calls, [false]);
});

test('live que não abriu solta o nó e devolve o erro original', async () => {
  const { calls, share } = setup();
  const failure = new Error('sem placa');
  await assert.rejects(share.handle('start_native_transmission', { captureAudio: true }, async () => { throw failure; }), failure);
  assert.deepEqual(calls, ['retain', 'release']);
});

test('troca que falha mantém o som; troca para mudo solta', async () => {
  const { calls, share, run } = setup();
  await share.handle('start_native_transmission', { captureAudio: true }, run);
  await assert.rejects(share.handle('switch_native_capture', { captureAudio: true }, async () => { throw new Error('x'); }));
  assert.deepEqual(calls, ['retain', true]);
  await share.handle('switch_native_capture', { captureAudio: false }, run);
  assert.deepEqual(calls, ['retain', true, false, 'release']);
});

test('recarregar enquanto o nó abre não deixa live sem página', async () => {
  const { calls, share, run } = setup();
  const starting = share.handle('start_native_transmission', { captureAudio: true }, run);
  share.forget();
  await assert.rejects(starting);
  assert.deepEqual(calls, ['retain', 'release']);
});

test('parada que falhou mantém o som da live que continua', async () => {
  const { calls, share, run } = setup();
  await share.handle('start_native_transmission', { captureAudio: true }, run);
  await assert.rejects(share.handle('stop_native_transmission', {}, async () => { throw new Error('x'); }));
  assert.deepEqual(calls, ['retain', true]);
});

test('outros comandos passam direto', async () => {
  const { calls, share, run } = setup();
  await share.handle('native_stream_stats', { a: 1 }, run);
  assert.deepEqual(calls, [undefined]);
});
