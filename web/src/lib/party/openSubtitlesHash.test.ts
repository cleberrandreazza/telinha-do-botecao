import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HASH_CHUNK, fetchOpenSubtitlesHash, openSubtitlesHash } from './openSubtitlesHash.ts';

function chunk(fill: (view: DataView) => void): Uint8Array {
  const bytes = new Uint8Array(HASH_CHUNK);
  fill(new DataView(bytes.buffer));
  return bytes;
}

test('hash soma tamanho e palavras de 64 bits do comeco e do fim', () => {
  const head = chunk((view) => view.setBigUint64(0, 1n, true));
  const tail = chunk((view) => view.setBigUint64(HASH_CHUNK - 8, 2n, true));
  assert.equal(openSubtitlesHash(head, tail, 131072), (131072 + 3).toString(16).padStart(16, '0'));
});

test('hash da a volta em 64 bits', () => {
  const head = chunk((view) => view.setBigUint64(0, 0xffffffffffffffffn, true));
  const tail = chunk(() => undefined);
  assert.equal(openSubtitlesHash(head, tail, 200_000), (200_000 - 1).toString(16).padStart(16, '0'));
});

test('le comeco e fim por Range e usa o tamanho do Content-Range', async () => {
  const size = 2_461_857_175;
  const asked: string[] = [];
  const fetchFn = async (_url: string, init?: { headers?: Record<string, string> }) => {
    const range = init?.headers?.Range ?? '';
    asked.push(range);
    const start = Number(/bytes=(\d+)-/.exec(range)?.[1] ?? 0);
    const body = start === 0 ? chunk((view) => view.setBigUint64(0, 5n, true)) : chunk(() => undefined);
    return {
      ok: true,
      status: 206,
      headers: { get: (name: string) => (name.toLowerCase() === 'content-range' ? `bytes ${start}-${start + HASH_CHUNK - 1}/${size}` : null) },
      arrayBuffer: async () => body.buffer as ArrayBuffer,
    };
  };
  const result = await fetchOpenSubtitlesHash('http://127.0.0.1:9/media', fetchFn);
  assert.deepEqual(result, { videoHash: (BigInt(size) + 5n).toString(16).padStart(16, '0'), videoSize: size });
  assert.deepEqual(asked, [`bytes=0-${HASH_CHUNK - 1}`, `bytes=${size - HASH_CHUNK}-${size - 1}`]);
});

test('sem Range (arquivo pequeno ou servidor sem 206) nao inventa hash', async () => {
  const fetchFn = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    arrayBuffer: async () => new ArrayBuffer(10),
  });
  assert.equal(await fetchOpenSubtitlesHash('http://127.0.0.1:9/media', fetchFn), null);
});
