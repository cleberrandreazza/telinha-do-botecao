import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeChunk, encodeChunk, encodeControl, parseControl, shouldInitiate } from './swarmProtocol.ts';

test('controle vai e volta', () => {
  assert.deepEqual(parseControl(encodeControl({ t: 'want', i: 7 })), { t: 'want', i: 7 });
  assert.deepEqual(parseControl(encodeControl({ t: 'bitfield', bits: 'AQ==' })), { t: 'bitfield', bits: 'AQ==' });
  assert.deepEqual(parseControl(encodeControl({ t: 'manifest-req' })), { t: 'manifest-req' });
});

test('manifesto só aceita hashes sha-256 hex', () => {
  const good = { t: 'manifest', size: 10, pieceSize: 4, total: 3, from: 0, hashes: ['a'.repeat(64)] } as const;
  assert.deepEqual(parseControl(JSON.stringify(good)), good);
  assert.equal(parseControl(JSON.stringify({ ...good, hashes: ['xyz'] })), null);
  assert.equal(parseControl(JSON.stringify({ ...good, size: -1 })), null);
});

test('rejeita lixo', () => {
  assert.equal(parseControl('não é json'), null);
  assert.equal(parseControl(JSON.stringify({ t: 'want', i: -1 })), null);
  assert.equal(parseControl(JSON.stringify({ t: 'want', i: 1.5 })), null);
  assert.equal(parseControl(JSON.stringify({ t: 'outro' })), null);
});

test('chunk binário vai e volta', () => {
  const payload = new Uint8Array([1, 2, 3, 4]);
  const decoded = decodeChunk(encodeChunk(12, 32768, payload));
  assert.ok(decoded);
  assert.equal(decoded!.index, 12);
  assert.equal(decoded!.offset, 32768);
  assert.deepEqual([...decoded!.payload], [1, 2, 3, 4]);
  assert.equal(decodeChunk(new ArrayBuffer(4)), null);
});

test('só um lado abre o canal', () => {
  assert.equal(shouldInitiate('p10', 'p2'), true);
  assert.equal(shouldInitiate('p2', 'p10'), false);
});
