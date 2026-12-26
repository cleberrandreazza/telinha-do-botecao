/** Tempo parado antes de dar a posição como definitiva: passa dos 280 ms da troca de tela. */
export const SETTLE_MS = 500;

export interface FollowRectClock {
  now(): number;
  request(callback: () => void): number;
  cancel(handle: number): void;
}

const browserClock: FollowRectClock = {
  now: () => performance.now(),
  request: (callback) => window.requestAnimationFrame(callback),
  cancel: (handle) => window.cancelAnimationFrame(handle),
};

/**
 * Acompanha a posição até ela parar. Animações com `transform` movem o elemento
 * sem mudar o tamanho, e o ResizeObserver não avisa.
 */
export function createRectFollower(
  read: () => DOMRect,
  send: (rect: DOMRect) => void,
  clock: FollowRectClock = browserClock,
) {
  let frame: number | null = null;
  let sent = '';
  let quietSince = 0;
  const tick = () => {
    frame = null;
    const rect = read();
    const key = `${rect.x},${rect.y},${rect.width},${rect.height}`;
    if (key !== sent) {
      sent = key;
      quietSince = clock.now();
      send(rect);
    }
    if (clock.now() - quietSince < SETTLE_MS) frame = clock.request(tick);
  };
  return {
    /** Algo pode ter mudado: envia de novo e segue até a posição parar. */
    poke() {
      sent = '';
      if (frame === null) frame = clock.request(tick);
    },
    stop() {
      if (frame !== null) clock.cancel(frame);
      frame = null;
    },
  };
}

/** Mantém uma janela nativa sobre o elemento. Devolve a limpeza. */
export function followElementRect(element: HTMLElement, send: (rect: DOMRect) => void): () => void {
  const follower = createRectFollower(() => element.getBoundingClientRect(), send);
  const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(follower.poke) : null;
  observer?.observe(element);
  window.addEventListener('resize', follower.poke);
  window.addEventListener('scroll', follower.poke, true);
  document.addEventListener('fullscreenchange', follower.poke);
  follower.poke();
  return () => {
    follower.stop();
    observer?.disconnect();
    window.removeEventListener('resize', follower.poke);
    window.removeEventListener('scroll', follower.poke, true);
    document.removeEventListener('fullscreenchange', follower.poke);
  };
}
