import type { ChatMessage } from './types';

export type ChatFileStep = 'own' | 'idle' | 'connecting' | 'downloading' | 'done' | 'failed' | 'gone';

type DownloadState = Pick<ChatMessage, 'downloadActive' | 'downloadProgress' | 'downloadError' | 'downloadDone'>;

/**
 * Etapa do cartão de arquivo. Os bytes vêm direto do computador de quem enviou: sem essa
 * pessoa na sala não há de onde baixar, mas o que já foi salvo continua salvo.
 */
export function chatFileStep(message: DownloadState, context: { own: boolean; senderPresent: boolean }): ChatFileStep {
  if (context.own) return 'own';
  // Sem progresso ainda: o canal com quem enviou está abrindo.
  if (message.downloadActive) return message.downloadProgress === undefined ? 'connecting' : 'downloading';
  if (message.downloadDone) return 'done';
  if (!context.senderPresent) return 'gone';
  return message.downloadError ? 'failed' : 'idle';
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const [value, unit] = bytes < 1024 * 1024 ? [bytes / 1024, 'KB'] : [bytes / (1024 * 1024), 'MB'];
  return `${value.toFixed(1).replace('.', ',')} ${unit}`;
}
