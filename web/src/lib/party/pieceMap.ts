export function pieceCount(size: number, pieceSize: number): number {
  return Math.ceil(size / pieceSize);
}

export function pieceLength(size: number, pieceSize: number, index: number): number {
  const start = index * pieceSize;
  return Math.max(0, Math.min(pieceSize, size - start));
}

/** Quais pedaços um par tem. */
export class Bitfield {
  readonly count: number;
  private readonly bits: Uint8Array;
  private have = 0;

  constructor(count: number) {
    this.count = count;
    this.bits = new Uint8Array(Math.ceil(count / 8));
  }

  has(index: number): boolean {
    if (index < 0 || index >= this.count) return false;
    return (this.bits[index >> 3] & (1 << (index & 7))) !== 0;
  }

  set(index: number): void {
    if (index < 0 || index >= this.count || this.has(index)) return;
    this.bits[index >> 3] |= 1 << (index & 7);
    this.have += 1;
  }

  clear(index: number): void {
    if (!this.has(index)) return;
    this.bits[index >> 3] &= ~(1 << (index & 7));
    this.have -= 1;
  }

  get size(): number {
    return this.have;
  }

  get complete(): boolean {
    return this.have === this.count;
  }

  toBase64(): string {
    let binary = '';
    for (const byte of this.bits) binary += String.fromCharCode(byte);
    return btoa(binary);
  }

  static fromBase64(value: string, count: number): Bitfield | null {
    let binary: string;
    try {
      binary = atob(value);
    } catch {
      return null;
    }
    if (binary.length !== Math.ceil(count / 8)) return null;
    const field = new Bitfield(count);
    for (let i = 0; i < count; i += 1) {
      if (binary.charCodeAt(i >> 3) & (1 << (i & 7))) field.set(i);
    }
    return field;
  }
}

/**
 * Escolhe o próximo pedaço a pedir a um par: o mais raro entre os que faltam e
 * que esse par tem. Empate vai para o primeiro a partir de `start`, que cada
 * cliente sorteia, para dois baixadores não pedirem os mesmos pedaços.
 */
export function pickPiece(
  local: Bitfield,
  remote: Bitfield,
  inflight: ReadonlySet<number>,
  availability: ArrayLike<number>,
  start = 0,
): number | null {
  const total = local.count;
  let best = -1;
  let bestRarity = Number.POSITIVE_INFINITY;
  for (let step = 0; step < total; step += 1) {
    const i = (start + step) % total;
    if (local.has(i) || inflight.has(i) || !remote.has(i)) continue;
    const rarity = availability[i] ?? 0;
    if (rarity < bestRarity) {
      best = i;
      bestRarity = rarity;
      if (rarity <= 1) break;
    }
  }
  return best < 0 ? null : best;
}
