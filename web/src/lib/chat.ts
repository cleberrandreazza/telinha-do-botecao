// ── Chat da sala (helpers puros, sem React) ─────────────

import type { ChatMessage } from './types';

/** Limite de caracteres por mensagem de chat. */
export const CHAT_MAX_LENGTH = 500;
/** Tamanho bruto máximo de GIFs; o data URL Base64 ocupa aproximadamente 5.34 MB. */
export const CHAT_GIF_MAX_BYTES = 4 * 1024 * 1024;
/** Limite de caracteres do data URL, incluindo prefixo e Base64. */
export const CHAT_GIF_MAX_DATA_URL_CHARS = Math.ceil(CHAT_GIF_MAX_BYTES / 3) * 4 + 32;

/**
 * Sanitiza texto de chat:
 * - remove caracteres de controle (mantendo `\n`);
 * - apara espaços das pontas;
 * - corta em `CHAT_MAX_LENGTH`;
 * - devolve `''` quando sobra só espaço em branco.
 */
export function sanitizeChatText(input: string): string {
  if (!input) return '';
  return input
    .replace(/[\x00-\x09\x0B-\x1F\x7F]/g, '')
    .trim()
    .slice(0, CHAT_MAX_LENGTH);
}

/** Só a CDN do Discord. Qualquer outro endereço não vira foto da sala. */
export function discordAvatarSrc(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 200) return undefined;
  try {
    const url = new URL(value);
    const pathOk = url.pathname.startsWith('/avatars/') || url.pathname.startsWith('/embed/avatars/');
    if (url.protocol === 'https:' && url.hostname === 'cdn.discordapp.com' && pathOk) return url.toString();
  } catch {
    return undefined;
  }
  return undefined;
}

/** Formata o horário da mensagem como `HH:MM` (24h, padrão pt-BR). */
export function formatChatTime(ts: number): string {
  const date = new Date(ts);
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

// ── Identidade da mensagem ─────────────────────────────

/** Quem está olhando o chat. */
export interface ChatIdentity {
  /** Identificador estável do navegador (sessionStorage) — sobrevive ao F5. */
  clientId?: string;
  /** peerId da conexão atual — muda a cada F5. */
  peerId?: string;
  /** Apelido — último recurso. */
  nickname?: string;
}

/**
 * Diz se a mensagem é minha.
 *
 * Ordem de confiança:
 * 1. `clientId` — o único que sobrevive ao F5 (o `from` guardado no
 *    histórico é o peerId da conexão antiga, que já morreu);
 * 2. `from` (peerId) — vale enquanto a conexão não caiu;
 * 3. apelido — último recurso, para mensagens sem `clientId`.
 *
 * Quando os dois lados têm `clientId`, ele manda: dois peers com o mesmo
 * apelido continuam sendo peers diferentes.
 */
export function isOwnMessage(
  message: { from?: string; nickname?: string; clientId?: string },
  me: ChatIdentity,
): boolean {
  const messageClientId = message.clientId?.trim();
  const myClientId = me.clientId?.trim();
  if (messageClientId && myClientId) {
    return messageClientId === myClientId;
  }

  if (message.from && me.peerId && message.from === me.peerId) {
    return true;
  }

  if (message.nickname && me.nickname && message.nickname === me.nickname) {
    return true;
  }

  return false;
}

/** Intervalo máximo entre duas mensagens da mesma pessoa para ficarem no mesmo grupo. */
export const CHAT_GROUP_WINDOW_MS = 5 * 60_000;

type GroupableMessage = Pick<ChatMessage, 'nickname' | 'ts' | 'clientId' | 'notice'>;

/**
 * A mensagem `next` continua o grupo de `prev` (mesmo autor, sem aviso no meio,
 * até 5 min depois)? Grupos mostram avatar, nome e hora só na primeira linha.
 */
export function continuesChatGroup(prev: GroupableMessage | undefined, next: GroupableMessage): boolean {
  if (!prev || prev.notice || next.notice) return false;
  const sameAuthor = prev.clientId && next.clientId ? prev.clientId === next.clientId : prev.nickname === next.nickname;
  return sameAuthor && next.ts - prev.ts >= 0 && next.ts - prev.ts <= CHAT_GROUP_WINDOW_MS;
}

/**
 * Mensagens de um canal de voz. `includeUnscoped` mantém aviso de entrada e saída
 * (sem canal) no chat de quem está sentado nesse canal.
 */
export function messagesForChannel<T extends { channelId?: string | null }>(
  messages: readonly T[],
  channelId: string | null | undefined,
  includeUnscoped = false,
): T[] {
  if (!channelId) return [];
  return messages.filter((message) => message.channelId === channelId || (includeUnscoped && !message.channelId));
}

/**
 * O histórico de um canal substitui só esse canal. Sem canal no envelope
 * (servidor antigo), a lista inteira é o histórico.
 */
export function mergeChatHistory<T extends { channelId?: string | null; pending?: boolean }>(
  prev: readonly T[],
  incoming: readonly T[],
  channelId?: string | null,
): T[] {
  const scope = channelId || incoming.find((message) => message.channelId)?.channelId || null;
  const stamped = scope
    ? incoming.map((message) => (message.channelId ? message : { ...message, channelId: scope }))
    : [...incoming];
  // Sem canal (saiu do assento, ou servidor antigo com lista vazia): não apaga
  // o fio de uma live que a pessoa ainda está assistindo.
  if (!scope) return incoming.length === 0 ? prev.filter((message) => Boolean(message.channelId)) : stamped;
  const rest = prev.filter((message) => !(message.channelId === scope && !message.pending));
  return [...stamped, ...rest];
}
