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
