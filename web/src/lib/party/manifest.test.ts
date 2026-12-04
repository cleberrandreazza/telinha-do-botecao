import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildManifest, manifestDigest, sha256Hex } from './manifest.ts';
import { FilePieceStore, MemoryPieceStore } from './pieceStore.ts';

test('sha256 conhecido', async () => {
  assert.equal(
    await sha256Hex(new TextEncoder().encode('abc')),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
});

test('manifesto tem um hash por pedaço e o digest muda com o conteúdo', async () => {
  const a = await buildManifest(new Blob([new Uint8Array(250).fill(1)]), 100);
  const b = await buildManifest(new Blob([new Uint8Array(250).fill(2)]), 100);
  assert.equal(a.hashes.length, 3);
  assert.equal(a.size, 250);
  assert.ok((await manifestDigest(a)) !== (await manifestDigest(b)));
  assert.equal(await manifestDigest(a), await manifestDigest({ ...a }));
});

test('store de arquivo fatia e o de memória remonta na ordem', async () => {
  const source = new Blob([new Uint8Array([1, 2, 3, 4, 5, 6, 7])]);
  const file = new FilePieceStore(source, 3);
  const mem = new MemoryPieceStore();
  for (let i = 0; i < 3; i += 1) {
    const piece = await file.get(i);
    assert.ok(piece);
    await mem.put(i, piece as Blob);
  }
  assert.equal((await file.get(3)), null);
  const whole = await mem.assemble(3, 'video/mp4');
  assert.deepEqual([...new Uint8Array(await whole.arrayBuffer())], [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(whole.type, 'video/mp4');
  let failed = false;
  await new MemoryPieceStore().assemble(1, 'x').catch(() => { failed = true; });
  assert.equal(failed, true);
});
