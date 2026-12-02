/** Classes Tailwind da grade do palco conforme quantas lives estão abertas. */
export function stageGridClass(slotCount: number): string {
  if (slotCount <= 1) return 'grid-cols-1 grid-rows-1';
  if (slotCount === 2) return 'grid-cols-2 grid-rows-1';
  if (slotCount <= 4) return 'grid-cols-2 grid-rows-2';
  return 'grid-cols-3 auto-rows-fr';
}