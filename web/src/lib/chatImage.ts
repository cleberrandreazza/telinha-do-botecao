export const CHAT_IMAGE_MAX_EDGE = 1280;
export const CHAT_IMAGE_QUALITY = 0.8;
export const CHAT_IMAGE_MAX_BYTES = 350 * 1024;

export interface CompressedChatImage {
  dataUrl: string;
  width: number;
  height: number;
  mimeType: 'image/webp' | 'image/jpeg';
  byteLength: number;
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