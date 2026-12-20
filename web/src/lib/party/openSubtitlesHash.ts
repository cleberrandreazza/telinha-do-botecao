/**
 * Hash do OpenSubtitles: tamanho do arquivo + soma (64 bits, little-endian) dos
 * primeiros e dos últimos 64 KB. Com ele o addon acha legendas feitas para o
 * mesmo arquivo; só pelo IMDb, alguns títulos voltam sem nenhuma (ex.: Proxies).
 */

export const HASH_CHUNK = 65536;
const MASK = 0xffffffffffffffffn;

export function openSubtitlesHash(head: Uint8Array, tail: Uint8Array, size: number): string {
  let hash = BigInt(size) & MASK;
  for (const bytes of [head, tail]) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let offset = 0; offset + 8 <= bytes.byteLength; offset += 8) {
      hash = (hash + view.getBigUint64(offset, true)) & MASK;
    }
  }
  return hash.toString(16).padStart(16, '0');
}

interface RangeResponse {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  arrayBuffer(): Promise<ArrayBuffer>;
}

export type RangeFetch = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<RangeResponse>;

async function readRange(url: string, start: number, end: number, fetchFn: RangeFetch, signal?: AbortSignal) {
  const response = await fetchFn(url, { headers: { Range: `bytes=${start}-${end}` }, signal });
  if (!response.ok || response.status !== 206) return null;
  const total = Number(/\/(\d+)\s*$/.exec(response.headers.get('content-range') ?? '')?.[1]);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength !== end - start + 1) return null;
  return { bytes, total };
}

/**
 * Lê o começo e o fim pelo servidor local (Range). No torrent, isso pede ao motor
 * as peças das pontas. `null` se o servidor não respondeu em partes ou o arquivo
 * é pequeno demais: hash errado traria legenda de outro arquivo.
 */
export async function fetchOpenSubtitlesHash(
  url: string,
  fetchFn: RangeFetch = fetch as unknown as RangeFetch,
  signal?: AbortSignal,
): Promise<{ videoHash: string; videoSize: number } | null> {
  const head = await readRange(url, 0, HASH_CHUNK - 1, fetchFn, signal);
  const size = head?.total ?? 0;
  if (!head || !Number.isSafeInteger(size) || size < HASH_CHUNK * 2) return null;
  const tail = await readRange(url, size - HASH_CHUNK, size - 1, fetchFn, signal);
  if (!tail || tail.total !== size) return null;
  return { videoHash: openSubtitlesHash(head.bytes, tail.bytes, size), videoSize: size };
}
