/** Limite do data URL embutido na mensagem (base64). */
export const CHAT_IMAGE_MAX_DATA_URL_CHARS = 480 * 1024;
export const CHAT_GIF_MAX_DATA_URL_CHARS = 6 * 1024 * 1024;

/** Arquivo anunciado no chat — os bytes vão por WebRTC. */
export const CHAT_FILE_MAX_BYTES = 50 * 1024 * 1024;
export const CHAT_FILE_ID_MAX = 64;
export const CHAT_FILE_NAME_MAX = 200;
export const CHAT_FILE_MIME_MAX = 120;

const IMAGE_PREFIXES = ['data:image/webp;base64,', 'data:image/jpeg;base64,', 'data:image/gif;base64,'];

export function readChatImageDataUrl(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const isGif = trimmed.startsWith('data:image/gif;base64,');
  if (!IMAGE_PREFIXES.some((prefix) => trimmed.startsWith(prefix))) return null;
  if (trimmed.length > (isGif ? CHAT_GIF_MAX_DATA_URL_CHARS : CHAT_IMAGE_MAX_DATA_URL_CHARS)) return null;
  return trimmed;
}

export function readChatFileAttachment(value) {
  if (!value || typeof value !== 'object') return null;
  const fileId = typeof value.fileId === 'string' ? value.fileId.trim().slice(0, CHAT_FILE_ID_MAX) : '';
  const name = typeof value.name === 'string' ? value.name.trim().slice(0, CHAT_FILE_NAME_MAX) : '';
  const mimeType = typeof value.mimeType === 'string' ? value.mimeType.trim().slice(0, CHAT_FILE_MIME_MAX) : 'application/octet-stream';
  const size = Number(value.size);
  if (!fileId || !name) return null;
  if (!Number.isFinite(size) || size <= 0 || size > CHAT_FILE_MAX_BYTES) return null;
  return { fileId, name, size, mimeType };
}
