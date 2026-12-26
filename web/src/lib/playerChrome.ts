/**
 * Regra única dos controles por cima do vídeo (Watch Party e lives, em janela ou tela cheia):
 * aparecem ao mexer o mouse, somem depois de PLAYER_CHROME_IDLE_MS parado. Ficam enquanto o
 * mouse está em cima da barra (ou o foco de teclado está nela) ou enquanto um menu, o arraste
 * da linha do tempo ou um erro está aberto. Nunca ficam fixos só porque o vídeo está pausado,
 * e nunca somem de vez: o próximo movimento do mouse traz de volta.
 */
export const PLAYER_CHROME_IDLE_MS = 3_000;

export function playerChromeVisible(state: { idle: boolean; held: boolean; pinned: boolean }): boolean {
  return !state.idle || state.held || state.pinned;
}

/** Players na tela e se os controles de cada um aparecem: o chat some e volta junto com eles. */
export function createPlayerChromeRegistry() {
  const players = new Map<symbol, boolean>();
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  return {
    set(id: symbol, visible: boolean) {
      if (players.get(id) === visible) return;
      players.set(id, visible);
      notify();
    },
    remove(id: symbol) {
      if (players.delete(id)) notify();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    /** `null` sem player na tela. */
    visible: (): boolean | null => (players.size === 0 ? null : [...players.values()].some(Boolean)),
  };
}

export const playerChromeRegistry = createPlayerChromeRegistry();
