/** Fica ausente depois de 10 minutos sem mouse, ponteiro ou tecla. */
export const AWAY_IDLE_MS = 10 * 60 * 1000;

export function idleLongEnough(lastActivityAt: number, now: number, idleMs = AWAY_IDLE_MS): boolean {
  return Number.isFinite(lastActivityAt) && Number.isFinite(now) && now - lastActivityAt >= idleMs;
}
