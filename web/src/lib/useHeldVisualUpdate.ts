import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import {
  isDesktopVisualPaused,
  queueVisualUpdate,
  subscribeDesktopVisualPause,
  takeHeldVisual,
  type HeldVisual,
} from './desktopVisualPause';

/** `true` enquanto a janela do app desktop não deve desenhar. No site fica `false`. */
export function useDesktopVisualPaused(): boolean {
  return useSyncExternalStore(subscribeDesktopVisualPause, isDesktopVisualPaused, () => false);
}

/**
 * Encaminha o valor ao React na hora, ou guarda só o mais recente enquanto
 * a pintura está pausada. Ao voltar o foco, o estado retido é o que renderiza.
 * Quem coleta (monitor, histórico, ABR) não passa por aqui.
 */
export function useHeldVisualDispatch<T>(commit: (value: T) => void): (value: T) => void {
  const commitRef = useRef(commit);
  commitRef.current = commit;
  const held = useRef<HeldVisual<T>>({ dirty: false, value: undefined });
  useEffect(() => subscribeDesktopVisualPause(() => {
    const next = takeHeldVisual(held.current, isDesktopVisualPaused());
    if (next.ok) commitRef.current(next.value);
  }), []);
  return useCallback((value: T) => {
    if (queueVisualUpdate(held.current, isDesktopVisualPaused(), value)) {
      commitRef.current(value);
    }
  }, []);
}
