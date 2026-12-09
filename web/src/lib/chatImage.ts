import { CHAT_GIF_MAX_BYTES, CHAT_GIF_MAX_DATA_URL_CHARS } from './chat';

export const CHAT_IMAGE_MAX_EDGE = 1280;
export const CHAT_IMAGE_QUALITY = 0.8;
export const CHAT_IMAGE_MAX_BYTES = 350 * 1024;

export interface CompressedChatImage {
  dataUrl: string;
  width: number;
  height: number;
  mimeType: 'image/webp' | 'image/jpeg' | 'image/gif';
  byteLength: number;
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Leitura do arquivo falhou'));
    };
    reader.onerror = () => reject(reader.error ?? new Error('Leitura do arquivo falhou'));
    reader.readAsDataURL(blob);
  });
}

function isGifFile(file: File | Blob): boolean {
  const type = file.type?.toLowerCase() ?? '';
  if (type === 'image/gif') return true;
  if (file instanceof File) return file.name.toLowerCase().endsWith('.gif');
  return false;
}

/** GIF animado: data URL direta, sem canvas (preserva frames). */
export async function readChatGifFile(file: File | Blob): Promise<CompressedChatImage> {
  if (typeof document === 'undefined') {
    throw new Error('readChatGifFile exige navegador');
  }
  const dataUrl = await blobToDataUrl(file);
  if (dataUrl.length > CHAT_GIF_MAX_DATA_URL_CHARS) {
    throw new Error('GIF acima de 4 MB para o chat');
  }
  const byteLength = dataUrlByteLength(dataUrl);
  if (byteLength > CHAT_GIF_MAX_BYTES) {
    throw new Error('GIF acima de 4 MB para o chat');
  }
  return {
    dataUrl,
    width: 0,
    height: 0,
    mimeType: 'image/gif',
    byteLength,
  };
}

export async function prepareChatImageForChat(file: File | Blob): Promise<CompressedChatImage> {
  if (isGifFile(file)) return readChatGifFile(file);
  return compressChatImage(file);
}

function scaleToFit(width: number, height: number, maxEdge: number) {
  const longest = Math.max(width, height);
  if (longest <= maxEdge) return { width, height };
  const factor = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(width * factor)),
    height: Math.max(1, Math.round(height * factor)),
  };
}

function dataUrlByteLength(dataUrl: string): number {
  const base64 = dataUrl.split(',', 2)[1] ?? '';
  return Math.floor((base64.length * 3) / 4);
}

async function canvasToMime(
  canvas: HTMLCanvasElement,
  preferWebp: boolean,
  quality: number,
): Promise<{ dataUrl: string; mimeType: 'image/webp' | 'image/jpeg' }> {
  const tryWebp = preferWebp
    ? canvas.toDataURL('image/webp', quality)
    : null;
  if (tryWebp && tryWebp.startsWith('data:image/webp')) {
    return { dataUrl: tryWebp, mimeType: 'image/webp' };
  }
  return { dataUrl: canvas.toDataURL('image/jpeg', quality), mimeType: 'image/jpeg' };
}

/**
 * Comprime uma imagem para envio no chat (máx. 1280px, ~350 KB).
 * Só roda no navegador (usa canvas).
 */
export async function compressChatImage(file: File | Blob): Promise<CompressedChatImage> {
  if (typeof document === 'undefined') {
    throw new Error('compressChatImage exige navegador');
  }
  const bitmap = await createImageBitmap(file);
  const { width, height } = scaleToFit(bitmap.width, bitmap.height, CHAT_IMAGE_MAX_EDGE);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    bitmap.close();
    throw new Error('Canvas indisponível');
  }
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();

  let quality = CHAT_IMAGE_QUALITY;
  let encoded = await canvasToMime(canvas, true, quality);
  let byteLength = dataUrlByteLength(encoded.dataUrl);
  while (byteLength > CHAT_IMAGE_MAX_BYTES && quality > 0.35) {
    quality -= 0.12;
    encoded = await canvasToMime(canvas, encoded.mimeType === 'image/webp', quality);
    byteLength = dataUrlByteLength(encoded.dataUrl);
  }
  if (byteLength > CHAT_IMAGE_MAX_BYTES) {
    throw new Error('A imagem continua grande depois da compressão');
  }
  return {
    dataUrl: encoded.dataUrl,
    width,
    height,
    mimeType: encoded.mimeType,
    byteLength,
  };
}
