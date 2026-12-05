/** Fica ausente depois de 10 minutos sem mouse, ponteiro ou tecla. */
export const AWAY_IDLE_MS = 10 * 60 * 1000;

export function idleLongEnough(lastActivityAt: number, now: number, idleMs = AWAY_IDLE_MS): boolean {
  return Number.isFinite(lastActivityAt) && Number.isFinite(now) && now - lastActivityAt >= idleMs;
}

/**
 * Vai para Ausente? Ninguém vai enquanto assiste uma live, transmite, fala ou está numa sessão
 * de watch party. O tempo parado vem do Windows inteiro no app desktop (mexer em outro programa
 * conta como presença); no site, só da janela do Telinha.
 */
export function shouldGoAway(input: {
  /** Tempo sem mouse/teclado dentro da janela do Telinha. */
  windowIdleMs: number;
  /** Tempo sem mouse/teclado em qualquer programa (só o app desktop sabe; `null` no site). */
  systemIdleMs: number | null;
  busy: boolean;
}): boolean {
  if (input.busy) return false;
  const idle = input.systemIdleMs ?? input.windowIdleMs;
  return Number.isFinite(idle) && idle >= AWAY_IDLE_MS;
}
