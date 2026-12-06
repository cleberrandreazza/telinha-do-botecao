import { useEffect, useLayoutEffect, useRef, type DependencyList, type RefObject } from 'react';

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

/**
 * Mudança de tamanho e lugar sem corte seco (FLIP): o elemento parte de onde estava e chega ao
 * lugar novo só com transform. A última caixa vem de um ResizeObserver, então nada mede o layout
 * a cada render; só a troca de `state` mede uma vez. Usado no mini player da live.
 */
export function useMorphAnimation(ref: RefObject<HTMLElement | null>, state: unknown, present: boolean): void {
  const lastRect = useRef<DOMRect | null>(null);
  const lastState = useRef(state);

  useEffect(() => {
    const node = ref.current;
    if (!present || !node) {
      lastRect.current = null;
      return undefined;
    }
    lastRect.current = node.getBoundingClientRect();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      lastRect.current = node.getBoundingClientRect();
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [present, ref]);

  useLayoutEffect(() => {
    const node = ref.current;
    const from = lastRect.current;
    const changed = lastState.current !== state;
    lastState.current = state;
    if (!changed || !node || !from || typeof node.animate !== 'function') return undefined;
    const to = node.getBoundingClientRect();
    lastRect.current = to;
    if (!from.width || !from.height || !to.width || !to.height) return undefined;
    if (prefersReducedMotion()) {
      const fade = node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160 });
      return () => fade.cancel();
    }
    const dx = from.left - to.left;
    const dy = from.top - to.top;
    const sx = from.width / to.width;
    const sy = from.height / to.height;
    const animation = node.animate(
      [
        { transformOrigin: 'top left', transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})` },
        { transformOrigin: 'top left', transform: 'none' },
      ],
      { duration: 380, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
    );
    return () => animation.cancel();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);
}
