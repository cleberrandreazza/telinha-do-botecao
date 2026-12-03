import { pieceCount } from './pieceMap.ts';

export interface PartyManifest {
  size: number;
  pieceSize: number;
  hashes: string[];
}

function hex(buffer: ArrayBuffer): string {
  let out = '';
  for (const byte of new Uint8Array(buffer)) out += byte.toString(16).padStart(2, '0');
  return out;
}

export async function sha256Hex(data: ArrayBuffer | Uint8Array): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', data as BufferSource));
}

/** Identificador do manifesto: quem tem o mesmo valor tem exatamente o mesmo arquivo. */
export async function manifestDigest(manifest: PartyManifest): Promise<string> {
  const text = `${manifest.size}:${manifest.pieceSize}:${manifest.hashes.join('')}`;
  return sha256Hex(new TextEncoder().encode(text));
}

/** Lê o arquivo em pedaços e calcula o hash de cada um. */
export async function buildManifest(
  file: Blob,
  pieceSize: number,
  onProgress?: (pct: number) => void,
): Promise<PartyManifest> {
  const count = pieceCount(file.size, pieceSize);
  const hashes: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const slice = file.slice(i * pieceSize, Math.min(file.size, (i + 1) * pieceSize));
    hashes.push(await sha256Hex(await slice.arrayBuffer()));
    onProgress?.(Math.round(((i + 1) / count) * 100));
  }
  return { size: file.size, pieceSize, hashes };
}
