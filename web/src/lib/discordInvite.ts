/** Chave do /telinha para quem está com o app fechado: o app a reconhece ao abrir e pergunta. */

/** Token da chave (`TLN-<token>`) dentro de um texto copiado. Só aceita esse formato exato. */
export function extractInviteToken(text: string): string | null {
  if (typeof text !== 'string' || text.length > 2000) return null;
  const match = /(?<![A-Za-z0-9_-])TLN-([A-Za-z0-9_-]{16,32})(?![A-Za-z0-9_-])/.exec(text);
  return match ? match[1] : null;
}

/** Chave detectada sempre pergunta; quem já está na sala da chave não é incomodado. */
export function clipboardInviteAction(input: { inRoom: boolean; currentCode: string; inviteCode: string }): 'ignore' | 'confirm' {
  if (!/^[A-HJ-NP-Z2-9]{6}$/.test(input.inviteCode)) return 'ignore';
  return input.inRoom && input.currentCode === input.inviteCode ? 'ignore' : 'confirm';
}
