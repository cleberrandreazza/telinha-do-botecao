export const CHAT_FILE_CHANNEL_LABEL = 'telinha-chat-file';
export const CHAT_FILE_CHUNK_BYTES = 16 * 1024;
export const CHAT_FILE_MAX_BYTES = 50 * 1024 * 1024;

export interface ChatFileAttachmentMeta {
  fileId: string;
  name: string;
  size: number;
  mimeType: string;
}

export type ChatFileControlMessage =
  | { type: 'file-request'; fileId: string }
  | { type: 'file-meta'; fileId: string; name: string; size: number; mimeType: string }
  | { type: 'file-error'; fileId: string; message: string }
  | { type: 'file-done'; fileId: string };

export function encodeChatFileControl(message: ChatFileControlMessage): string {
  return JSON.stringify(message);
}

export function parseChatFileControl(data: string): ChatFileControlMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const record = parsed as Record<string, unknown>;
  const type = record.type;
  const fileId = typeof record.fileId === 'string' ? record.fileId : '';
  if (!fileId) return null;
  if (type === 'file-request') return { type, fileId };
  if (type === 'file-done') return { type, fileId };
  if (type === 'file-error') {
    return {
      type,
      fileId,
      message: typeof record.message === 'string' ? record.message.slice(0, 200) : 'erro',
    };
  }
  if (type === 'file-meta') {
    const name = typeof record.name === 'string' ? record.name : '';
    const size = Number(record.size);
    const mimeType = typeof record.mimeType === 'string' ? record.mimeType : 'application/octet-stream';
    if (!name || !Number.isFinite(size) || size <= 0 || size > CHAT_FILE_MAX_BYTES) return null;
    return { type, fileId, name, size, mimeType };
  }
  return null;
}

export function generateChatFileId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `f_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function triggerBlobDownload(name: string, blob: Blob): void {
  if (typeof document === 'undefined') return;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  URL.revokeObjectURL(url);
}