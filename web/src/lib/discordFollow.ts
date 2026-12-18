/** Modo "Seguir o Discord": o app fica na sala do canal de voz em que a pessoa está. */

/** Só inscreve no servidor com o modo ligado e uma sessão Discord guardada. */
export function discordFollowSubscription(enabled: boolean, sessionToken: string): string | null {
  return enabled && /^[A-Za-z0-9_-]{40,64}$/.test(sessionToken) ? sessionToken : null;
}

/**
 * O servidor diz em que sala o canal de voz está. Entra se ainda não está nela e se a pessoa não
 * saiu dela de propósito (saída manual vale até o canal de voz mudar).
 */
export function shouldFollowJoin(input: { enabled: boolean; code: string | null; inRoom: boolean; currentCode: string; suppressedCode: string | null }): boolean {
  const { code } = input;
  if (!input.enabled || !code || !/^[A-HJ-NP-Z2-9]{6}$/.test(code)) return false;
  if (input.inRoom && input.currentCode === code) return false;
  return input.suppressedCode !== code;
}
