/** Espera entre o fim do vídeo e o próximo da fila começar sozinho. */
export const NEXT_IN_QUEUE_MS = 10_000;

/** Segundos que faltam, para mostrar no botão. Vai de 10 a 0, sem passar disso. */
export function secondsUntilNext(deadline: number, now: number): number {
  const left = Math.min(NEXT_IN_QUEUE_MS, Math.max(0, deadline - now));
  return Math.ceil(left / 1000);
}

/**
 * Identifica uma contagem. Muda quando outro vídeo termina ou quando o primeiro da fila troca,
 * e aí a contagem recomeça. Só conta se o servidor confirmou o fim (`endedSeq`): o fim visto
 * só por este player pode ser uma leitura que falhou, e pular o vídeo de todos seria errado.
 * Vale para todos na sessão: a contagem aparece para quem só assiste, e o avanço automático
 * pode partir de qualquer um (o servidor só aceita quando a sala já terminou e há próximo).
 */
export function nextCountdownKey(input: { hasNext: boolean; endedSeq: number | null; nextId?: string }): string | null {
  if (!input.hasNext || input.endedSeq === null || !input.nextId) return null;
  return `${input.endedSeq}:${input.nextId}`;
}
