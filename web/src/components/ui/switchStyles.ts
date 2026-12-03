/**
 * Geometria única dos toggles. O trilho não usa `border` (ele empurra o knob 1px para baixo
 * e para a direita no estado desligado): o contorno é um anel `inset`, que não ocupa espaço.
 * Folga de 2px nos quatro lados, nos dois estados.
 */
export type SwitchSize = 'md' | 'sm';

const TRACK: Record<SwitchSize, string> = {
  md: 'w-11 h-6', // 44 x 24, knob 20, curso 20
  sm: 'w-9 h-5', // 36 x 20, knob 16, curso 16
};
const KNOB: Record<SwitchSize, string> = { md: 'w-5 h-5', sm: 'w-4 h-4' };
const TRAVEL: Record<SwitchSize, string> = { md: 'translate-x-5', sm: 'translate-x-4' };

export function switchTrackClass(on: boolean, size: SwitchSize = 'md'): string {
  return (
    `relative shrink-0 ${TRACK[size]} rounded-full cursor-pointer transition-colors duration-fast ease-out ` +
    (on ? 'bg-primary' : 'bg-surface-container-high ring-1 ring-inset ring-outline-variant/40')
  );
}

export function switchKnobClass(on: boolean, size: SwitchSize = 'md'): string {
  return (
    `absolute top-0.5 left-0.5 ${KNOB[size]} rounded-full ` +
    'transition-[transform,background-color] duration-fast ease-out ' +
    (on ? `${TRAVEL[size]} bg-on-primary` : 'translate-x-0 bg-outline')
  );
}
