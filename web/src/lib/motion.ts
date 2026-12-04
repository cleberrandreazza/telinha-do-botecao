import { useEffect, type DependencyList, type RefObject } from 'react';

/** Quem pediu menos movimento no sistema recebe só um fade curto. */
function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
}

/**
 * Entrada suave quando a tela muda sem desmontar o elemento (troca de aba, voltar do detalhe).
 * Usa só opacity + transform: barato para a GPU e não reinicia a rolagem nem os observers.
 */
export function useEnterAnimation(ref: RefObject<HTMLElement | null>, deps: DependencyList, enabled = true): void {
  useEffect(() => {
    const node = ref.current;
    if (!enabled || !node || typeof node.animate !== 'function') return;
    const reduced = prefersReducedMotion();
    const animation = node.animate(
      reduced
        ? [{ opacity: 0 }, { opacity: 1 }]
        : [{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }],
      { duration: reduced ? 120 : 280, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
    );
    return () => animation.cancel();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}
