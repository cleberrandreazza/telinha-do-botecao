/** Retângulo de um controle de janela (getBoundingClientRect). */
export interface ControlRect {
  top: number;
  right: number;
  width: number;
  height: number;
}

/** Altura do gatilho no topo da janela, em px. */
export const TRIGGER_HEIGHT = 10;
/** Tempo com o ponteiro dentro do gatilho antes de mostrar a faixa. */
export const SHOW_DELAY_MS = 120;
/** Tempo fora da faixa e do gatilho antes de esconder. */
export const HIDE_DELAY_MS = 300;
/** Até esta altura o gatilho confere se o canto superior direito está ocupado. */
export const CORNER_SCAN_Y = 40;

/** True se algum controle de janela visível ocupa o canto superior direito. */
export function cornerTaken(rects: ControlRect[], viewportWidth: number): boolean {
  return rects.some((rect) => rect.width > 0 && rect.height > 0 && rect.top < 36 && rect.right > viewportWidth - 60);
}

/** Ponteiro saiu da janela pelo topo (a borda de redimensionar do Windows tem 4 px). */
export function isTopExit(relatedTarget: EventTarget | null, clientY: number): boolean {
  return relatedTarget === null && clientY <= TRIGGER_HEIGHT;
}
