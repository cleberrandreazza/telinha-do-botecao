import { pieceLength } from './pieceMap.ts';

/** Onde ficam os pedaços já baixados (ou o arquivo original do anfitrião). */
export interface PieceStore {
  get(index: number): Promise<Blob | null>;
  put(index: number, data: Blob): Promise<void>;
  /** Junta tudo num Blob que o <video> toca. Só vale com todos os pedaços. */
  assemble(count: number, mimeType: string): Promise<Blob>;
  dispose(): Promise<void>;
}

/** Arquivo que o anfitrião escolheu: os pedaços são fatias dele. */
export class FilePieceStore implements PieceStore {
  private readonly file: Blob;
  private readonly pieceSize: number;

  constructor(file: Blob, pieceSize: number) {
    this.file = file;
    this.pieceSize = pieceSize;
  }

  async get(index: number): Promise<Blob | null> {
    const length = pieceLength(this.file.size, this.pieceSize, index);
    if (length <= 0) return null;
    const start = index * this.pieceSize;
    return this.file.slice(start, start + length);
  }

  async put(): Promise<void> {}

  async assemble(_count: number, mimeType: string): Promise<Blob> {
    return this.file.slice(0, this.file.size, mimeType);
  }

  async dispose(): Promise<void> {}
}

export class MemoryPieceStore implements PieceStore {
  private readonly pieces = new Map<number, Blob>();

  async get(index: number): Promise<Blob | null> {
    return this.pieces.get(index) ?? null;
  }

  async put(index: number, data: Blob): Promise<void> {
    this.pieces.set(index, data);
  }

  async assemble(count: number, mimeType: string): Promise<Blob> {
    const parts: Blob[] = [];
    for (let i = 0; i < count; i += 1) {
      const piece = this.pieces.get(i);
      if (!piece) throw new Error(`pedaço ${i} ausente`);
      parts.push(piece);
    }
    return new Blob(parts, { type: mimeType });
  }

  async dispose(): Promise<void> {
    this.pieces.clear();
  }
}

/**
 * Um arquivo por pedaço no OPFS (disco do navegador). Evita guardar um filme
 * inteiro na memória e dispensa reescrever um arquivo grande a cada pedaço.
 */
export class OpfsPieceStore implements PieceStore {
  private readonly root: FileSystemDirectoryHandle;
  private readonly dir: FileSystemDirectoryHandle;
  private readonly dirName: string;

  private constructor(root: FileSystemDirectoryHandle, dir: FileSystemDirectoryHandle, dirName: string) {
    this.root = root;
    this.dir = dir;
    this.dirName = dirName;
  }

  static async open(name: string): Promise<OpfsPieceStore | null> {
    try {
      const storage = typeof navigator === 'undefined' ? null : navigator.storage;
      if (!storage?.getDirectory) return null;
      const root = await storage.getDirectory();
      const dirName = `party-${name.replace(/[^a-zA-Z0-9_-]/g, '')}`;
      await root.removeEntry(dirName, { recursive: true }).catch(() => undefined);
      const dir = await root.getDirectoryHandle(dirName, { create: true });
      return new OpfsPieceStore(root, dir, dirName);
    } catch {
      return null;
    }
  }

  async get(index: number): Promise<Blob | null> {
    try {
      const handle = await this.dir.getFileHandle(`p${index}`);
      return await handle.getFile();
    } catch {
      return null;
    }
  }

  async put(index: number, data: Blob): Promise<void> {
    const handle = await this.dir.getFileHandle(`p${index}`, { create: true });
    const writable = await handle.createWritable();
    await writable.write(data);
    await writable.close();
  }

  async assemble(count: number, mimeType: string): Promise<Blob> {
    const parts: Blob[] = [];
    for (let i = 0; i < count; i += 1) {
      const piece = await this.get(i);
      if (!piece) throw new Error(`pedaço ${i} ausente`);
      parts.push(piece);
    }
    return new Blob(parts, { type: mimeType });
  }

  async dispose(): Promise<void> {
    await this.root.removeEntry(this.dirName, { recursive: true }).catch(() => undefined);
  }
}

export async function openDownloadStore(partyId: string): Promise<PieceStore> {
  return (await OpfsPieceStore.open(partyId)) ?? new MemoryPieceStore();
}
