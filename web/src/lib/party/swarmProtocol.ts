export const PARTY_SWARM_CHANNEL = 'telinha-party-swarm';
/** Pedaço do arquivo (verificado por hash) e tamanho de cada mensagem do canal. */
export const PARTY_PIECE_BYTES = 1024 * 1024;
export const PARTY_SUBCHUNK_BYTES = 16 * 1024;
/** Hashes por mensagem de manifesto (64 caracteres cada, bem abaixo do teto do SCTP). */
export const PARTY_MANIFEST_BATCH = 1000;
const HEADER_BYTES = 8;

export type SwarmControl =
  | { t: 'manifest-req' }
  | { t: 'manifest'; size: number; pieceSize: number; total: number; from: number; hashes: string[] }
  | { t: 'bitfield'; bits: string }
  | { t: 'have'; i: number }
  | { t: 'want'; i: number }
  | { t: 'nope'; i: number };

export function encodeControl(message: SwarmControl): string {
  return JSON.stringify(message);
}

const HEX64 = /^[0-9a-f]{64}$/;

function isIndex(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < 1e7;
}

export function parseControl(data: string): SwarmControl | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const m = parsed as Record<string, unknown>;
  switch (m.t) {
    case 'manifest-req':
      return { t: 'manifest-req' };
    case 'bitfield':
      return typeof m.bits === 'string' && m.bits.length < 4096 ? { t: 'bitfield', bits: m.bits } : null;
    case 'have':
    case 'want':
    case 'nope':
      return isIndex(m.i) ? { t: m.t, i: m.i } : null;
    case 'manifest': {
      const { size, pieceSize, total, from, hashes } = m;
      if (!isIndex(total) || !isIndex(from) || !Array.isArray(hashes)) return null;
      if (typeof size !== 'number' || !Number.isInteger(size) || size <= 0) return null;
      if (typeof pieceSize !== 'number' || !Number.isInteger(pieceSize) || pieceSize <= 0) return null;
      if (hashes.length > PARTY_MANIFEST_BATCH || !hashes.every((h) => typeof h === 'string' && HEX64.test(h))) return null;
      return { t: 'manifest', size, pieceSize, total, from, hashes: hashes as string[] };
    }
    default:
      return null;
  }
}

export interface SwarmChunk {
  index: number;
  offset: number;
  payload: Uint8Array;
}

export function encodeChunk(index: number, offset: number, payload: Uint8Array): ArrayBuffer {
  const out = new ArrayBuffer(HEADER_BYTES + payload.byteLength);
  const view = new DataView(out);
  view.setUint32(0, index);
  view.setUint32(4, offset);
  new Uint8Array(out, HEADER_BYTES).set(payload);
  return out;
}

export function decodeChunk(buffer: ArrayBuffer): SwarmChunk | null {
  if (buffer.byteLength <= HEADER_BYTES) return null;
  const view = new DataView(buffer);
  return {
    index: view.getUint32(0),
    offset: view.getUint32(4),
    payload: new Uint8Array(buffer, HEADER_BYTES),
  };
}

/** Peer de menor id espera; o de maior id abre o canal (evita dois offers cruzados). */
export function shouldInitiate(myPeerId: string, otherPeerId: string): boolean {
  const mine = Number(myPeerId.replace(/\D/g, ''));
  const other = Number(otherPeerId.replace(/\D/g, ''));
  if (Number.isFinite(mine) && Number.isFinite(other) && mine !== other) return mine > other;
  return myPeerId > otherPeerId;
}
