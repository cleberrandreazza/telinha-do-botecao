/**
 * Colunas da grade de lives abertas. Grade quase quadrada: com N lives o conjunto continua
 * cabendo no 16:9 do palco e do mini player (2 → 2, 3–4 → 2×2, 5–9 → 3×3, 10+ → 4 colunas).
 */
export function liveGridColumns(count: number): 1 | 2 | 3 | 4 {
  if (count <= 1) return 1;
  return Math.min(4, Math.ceil(Math.sqrt(count))) as 2 | 3 | 4;
}

/** Nome curto do mini player: "alex", "alex e zk", "alex e mais 3". */
export function miniLiveLabel(names: readonly string[]): string {
  if (names.length === 0) return '';
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} e ${names[1]}`;
  return `${names[0]} e mais ${names.length - 1}`;
}

/**
 * Entrar numa sessão nova da watch party fecha as lives abertas.
 * Voltar para a sessão em que a pessoa já estava não fecha.
 */
export function partyJoinClosesLives(previousSessionId: string | null, nextSessionId: string | null): boolean {
  return nextSessionId !== null && nextSessionId !== previousSessionId;
}
