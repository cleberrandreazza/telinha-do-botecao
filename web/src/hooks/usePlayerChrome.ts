import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type FocusEvent } from 'react';
import { PLAYER_CHROME_IDLE_MS, playerChromeRegistry, playerChromeVisible } from '../lib/playerChrome';

/** Os controles do player estão na tela? `null` sem player. */
export function usePlayerChromeShown(): boolean | null {
  return useSyncExternalStore(playerChromeRegistry.subscribe, playerChromeRegistry.visible);
}

/**
 * Controles do player que somem com o mouse parado (ver lib/playerChrome).
 * `pinned`: menu aberto, arraste da linha do tempo ou erro na tela.
 * `area` vai no elemento do vídeo; `bar` em cada barra de controles.
 */
export function usePlayerChrome(pinned = false) {
  const [idle, setIdle] = useState(false);
  const [held, setHeld] = useState(false);
  const timer = useRef<number | null>(null);

  const clear = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  };

  const arm = useCallback(() => {
    setIdle(false);
    clear();
    timer.current = window.setTimeout(() => setIdle(true), PLAYER_CHROME_IDLE_MS);
  }, []);

  const hide = useCallback(() => {
    clear();
    setIdle(true);
    setHeld(false);
  }, []);

  useEffect(() => {
    arm();
    return clear;
  }, [arm]);

  // Fechar um menu ou soltar a linha do tempo recomeça a contagem, em vez de sumir na hora.
  const wasPinned = useRef(pinned);
  useEffect(() => {
    if (wasPinned.current && !pinned) arm();
    wasPinned.current = pinned;
  }, [pinned, arm]);

  const visible = playerChromeVisible({ idle, held, pinned });
  const [id] = useState(() => Symbol('player'));
  useEffect(() => { playerChromeRegistry.set(id, visible); }, [id, visible]);
  useEffect(() => () => playerChromeRegistry.remove(id), [id]);

  return {
    visible,
    arm,
    area: {
      onMouseMove: arm,
      onPointerDown: arm,
      onMouseLeave: hide,
    },
    bar: {
      onMouseEnter: () => setHeld(true),
      onMouseLeave: () => {
        setHeld(false);
        arm();
      },
      // Só o foco de teclado segura: depois de um clique o botão fica focado e os controles
      // ficavam fixos para sempre.
      onFocus: (event: FocusEvent<HTMLElement>) => {
        if (event.target instanceof HTMLElement && event.target.matches(':focus-visible')) setHeld(true);
      },
      onBlur: (event: FocusEvent<HTMLElement>) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setHeld(false);
      },
    },
  };
}
