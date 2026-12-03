/** Sincronização /telinha → app (opt-in por pessoa, desligado por padrão). */

/** Segundos do aviso antes de entrar sozinho; "Cancelar" interrompe. */
export const DISCORD_SYNC_COUNTDOWN_SECONDS = 5;

export type DiscordInviteAction = 'ignore' | 'countdown' | 'confirm';

/**
 * Quem já está na sala chamada não é incomodado. Quem está em outra sala escolhe
 * (sem entrada automática, para não derrubar uma live). Quem está fora de sala vê o aviso com contagem.
 */
export function discordInviteAction(input: { inRoom: boolean; currentCode: string; inviteCode: string }): DiscordInviteAction {
  if (!/^[A-HJ-NP-Z2-9]{6}$/.test(input.inviteCode)) return 'ignore';
  if (input.inRoom && input.currentCode === input.inviteCode) return 'ignore';
  return input.inRoom ? 'confirm' : 'countdown';
}

/** Só inscreve no servidor com o opt-in ligado e uma sessão Discord guardada. */
export function discordSyncSubscription(enabled: boolean, sessionToken: string): string | null {
  return enabled && /^[A-Za-z0-9_-]{40,64}$/.test(sessionToken) ? sessionToken : null;
}

/** Token da chave do /telinha (`TLN-<token>`) dentro de um texto copiado. Só aceita esse formato exato. */
export function extractInviteToken(text: string): string | null {
  if (typeof text !== 'string' || text.length > 2000) return null;
  const match = /(?<![A-Za-z0-9_-])TLN-([A-Za-z0-9_-]{16,32})(?![A-Za-z0-9_-])/.exec(text);
  return match ? match[1] : null;
}

/** Chave detectada na área de transferência sempre pergunta; nunca entra sozinho. */
export function clipboardInviteAction(input: { inRoom: boolean; currentCode: string; inviteCode: string }): 'ignore' | 'confirm' {
  return discordInviteAction(input) === 'ignore' ? 'ignore' : 'confirm';
}
