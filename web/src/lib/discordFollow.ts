/** Modo "Seguir o Discord": o app fica na sala do canal de voz em que a pessoa está. */

import type { ClientMessage } from './types';

/** Só inscreve no servidor com o modo ligado e uma sessão Discord guardada. */
export function discordFollowSubscription(enabled: boolean, sessionToken: string): string | null {
  return enabled && /^[A-Za-z0-9_-]{40,64}$/.test(sessionToken) ? sessionToken : null;
}

/**
 * Inscrição enviada ao servidor, que lê a call pelo bot do Discord (gateway). Sem modo ligado ou sem
 * sessão válida não há inscrição.
 */
export function discordFollowMessage(enabled: boolean, sessionToken: string): Extract<ClientMessage, { type: 'discord-voice-state' }> | null {
  const discordSession = discordFollowSubscription(enabled, sessionToken);
  return discordSession ? { type: 'discord-voice-state', discordSession, follow: true } : null;
}

const DISCORD_ROOM_CODE = /^[A-HJ-NP-Z2-9]{6}$/;

/**
 * O servidor diz em que sala o canal de voz está. Entra se ainda não está nela e se a pessoa não
 * saiu dela de propósito (saída manual vale até o canal de voz mudar). Numa sala temporária não
 * troca sozinho: só com pedido explícito ("Sincronizar").
 */
export function shouldFollowJoin(input: {
  enabled: boolean;
  code: string | null;
  inRoom: boolean;
  /** A sala atual não é a do Discord. */
  temporaryRoom: boolean;
  /** A pessoa clicou em "Sincronizar com o Discord". */
  requested: boolean;
  currentCode: string;
  suppressedCode: string | null;
}): boolean {
  const { code } = input;
  if (!input.enabled || !code || !DISCORD_ROOM_CODE.test(code)) return false;
  if (input.inRoom && input.temporaryRoom && !input.requested) return false;
  if (input.inRoom && input.currentCode === code) return false;
  return input.suppressedCode !== code;
}

/**
 * Código do canal de voz a oferecer como botão numa sala temporária. Null quando não há oferta:
 * modo desligado, fora de sala, sala já é a do canal, código inválido ou sala do Discord.
 */
export function discordOffer(input: { enabled: boolean; code: string | null; inRoom: boolean; temporaryRoom: boolean; currentCode: string }): string | null {
  const { code } = input;
  if (!input.enabled || !input.inRoom || !input.temporaryRoom || !code || !DISCORD_ROOM_CODE.test(code)) return null;
  return code === input.currentCode ? null : code;
}

/** Resultado de "Sincronizar com o Discord". */
export type DiscordSyncResult = 'ok' | 'no-call' | 'desktop-only' | 'signed-out' | 'follow-off' | 'failed';

export const DISCORD_SYNC_MESSAGES: Record<DiscordSyncResult, string> = {
  ok: 'Sincronizado',
  'no-call': 'Você não está em um canal de voz do Discord',
  'desktop-only': 'A sincronização com o Discord só funciona no aplicativo',
  'signed-out': 'Conecte sua conta do Discord nas Configurações',
  'follow-off': 'Ligue “Seguir o Discord” nas Configurações',
  failed: 'Não deu para sincronizar. Tente de novo',
};

/** Motivo para nem pedir a sincronização; null quando dá para pedir. */
export function discordSyncBlocker(input: { desktop: boolean; enabled: boolean; sessionToken: string }): DiscordSyncResult | null {
  if (!input.desktop) return 'desktop-only';
  if (!discordFollowSubscription(true, input.sessionToken)) return 'signed-out';
  return input.enabled ? null : 'follow-off';
}
