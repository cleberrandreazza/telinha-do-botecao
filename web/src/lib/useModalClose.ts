import { useCallback, useEffect, useRef, useState } from 'react';

/** Duração da animação de saída das modais (ms). Mantenha igual a `fast` no tailwind.config.js. */
export const MODAL_EXIT_MS = 180;

/**
 * Fecha a modal depois de tocar a animação de saída.
 * Com "reduzir movimento" no sistema fecha na hora.
 */
export function useModalClose(onClose: () => void) {
  const [closing, setClosing] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const requestClose = useCallback(() => {
    if (closing) return;
    const reduce =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) {
      onClose();
      return;
    }
    setClosing(true);
    timer.current = setTimeout(onClose, MODAL_EXIT_MS);
  }, [closing, onClose]);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  return { closing, requestClose };
}
