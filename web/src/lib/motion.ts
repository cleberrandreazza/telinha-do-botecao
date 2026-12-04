import { useEffect, type DependencyList, type RefObject } from 'react';

/** Quem pediu menos movimento no sistema recebe só um fade curto. */
function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
}

/**
 * Entrada suave quando a tela muda sem desmontar o elemento (troca de aba, voltar do detalhe).
 * Usa só opacity + transform: barato para a GPU e não reinicia a rolagem nem os observers.
 */
export type EnterDirection = 'forward' | 'back' | 'up';

const OFFSET: Record<EnterDirection, string> = {
  // Avançar entra pela direita; voltar entra pela esquerda, como uma pilha de telas.
  forward: 'translateX(40px)',
  back: 'translateX(-40px)',
  up: 'translateY(16px)',
};

export function useEnterAnimation(
  ref: RefObject<HTMLElement | null>,
  deps: DependencyList,
  enabled = true,
  direction: EnterDirection | (() => EnterDirection) = 'up',
): void {
  useEffect(() => {
    const node = ref.current;
    const dir = typeof direction === 'function' ? direction() : direction;
    if (!enabled || !node || typeof node.animate !== 'function') return;
    const reduced = prefersReducedMotion();
    const animation = node.animate(
      reduced
        ? [{ opacity: 0 }, { opacity: 1 }]
        : [{ opacity: 0, transform: OFFSET[dir] }, { opacity: 1, transform: 'none' }],
      { duration: reduced ? 160 : 380, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
    );
    return () => animation.cancel();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}
