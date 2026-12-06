/** Avançar / abrir detalhe = 1. Voltar / fechar = -1. */
export type ScreenDirection = 1 | -1;

/**
 * Profundidade maior avança. Profundidade menor volta.
 * A primeira tela e um passo na mesma profundidade seguem em frente.
 */
export function screenDirection(previousDepth: number | null, nextDepth: number): ScreenDirection {
  if (previousDepth === null || nextDepth >= previousDepth) return 1;
  return -1;
}
