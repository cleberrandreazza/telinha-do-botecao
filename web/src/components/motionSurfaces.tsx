import type { Transition, Variants } from 'motion/react';

/** Curva única da Seção 8. */
export const SURFACE_EASE: [number, number, number, number] = [0.2, 0, 0, 1];

export const MODAL_TRANSITION: Transition = { duration: 0.2, ease: SURFACE_EASE };
export const SLIDE_TRANSITION: Transition = { duration: 0.24, ease: SURFACE_EASE };

export const modalBackdrop: Variants = {
  closed: { opacity: 0 },
  open: { opacity: 1 },
};

export const modalPanel: Variants = {
  closed: { opacity: 0, scale: 0.96 },
  open: { opacity: 1, scale: 1 },
};

/** Painel que entra pela direita, ou gaveta que entra pela esquerda. Só x e opacity. */
export function slideMotion(edge: 'left' | 'right') {
  const x = edge === 'left' ? -24 : 24;
  return {
    initial: { opacity: 0, x },
    animate: { opacity: 1, x: 0 },
    exit: { opacity: 0, x },
    transition: SLIDE_TRANSITION,
  };
}
