/**
 * Regras puras dos gestos no palco de lives (sem React): o próximo destaque ao apertar o spotlight
 * da live, arraste para trocar de lugar e Alt+seta para mover pelo teclado.
 */

/** Distância, em px, a partir da qual um toque vira arraste. */
export const STAGE_DRAG_THRESHOLD_PX = 6;

export interface StagePoint {
  x: number;
  y: number;
}

/** Já andou o bastante para contar como arraste? */
export function stageGestureMoved(start: StagePoint, point: StagePoint): boolean {
  return Math.hypot(point.x - start.x, point.y - start.y) > STAGE_DRAG_THRESHOLD_PX;
}

/** Arraste começa só com mouse ou caneta; toque não troca de lugar. */
export function stageDragAccepted(pointerType: string): boolean {
  return pointerType === 'mouse' || pointerType === 'pen';
}

/** Seletor dos elementos de controle: o arraste nunca começa neles. */
export const STAGE_CONTROL_SELECTOR = 'button, input, a, select, textarea, [data-player-controls], .player-chrome';

/**
 * Próximo destaque ao apertar o spotlight de uma live. Com menos de duas lives não há destaque.
 * Apertar na live destacada tira o destaque; apertar em outra troca.
 */
export function nextStageFocus(current: string | null, clicked: string, ids: readonly string[]): string | null {
  if (ids.length < 2 || !ids.includes(clicked)) return null;
  return current === clicked ? null : clicked;
}

/** O destaque em vigor: some se a live saiu do palco ou se sobrou uma só. */
export function effectiveStageFocus(focus: string | null, ids: readonly string[]): string | null {
  if (focus === null || ids.length < 2) return null;
  return ids.includes(focus) ? focus : null;
}

/** Alt+seta esquerda/direita move a live uma posição. Qualquer outra tecla não move. */
export function stageKeyboardMove(key: string, altKey: boolean): -1 | 1 | null {
  if (!altKey) return null;
  if (key === 'ArrowLeft') return -1;
  if (key === 'ArrowRight') return 1;
  return null;
}

/** Lista do menu: em que posição a linha cai depois de andar `dy` px, com linhas de `pitch` px. */
export function stageListDropIndex(from: number, dy: number, pitch: number, count: number): number {
  if (pitch <= 0) return from;
  return Math.max(0, Math.min(count - 1, from + Math.round(dy / pitch)));
}

/** Quantas linhas a linha `index` anda para abrir espaço para a que saiu de `from` e vai cair em `to`. */
export function stageListShift(index: number, from: number, to: number): -1 | 0 | 1 {
  if (index > from && index <= to) return -1;
  if (index < from && index >= to) return 1;
  return 0;
}
