import type { PetMood } from './petSettings';

/** Duração do adeus triste do PET, em ms. */
export const PET_SAD_DURATION_MS = 6000;
/** Sem mouse nem teclado, em qualquer programa, por este tempo: o Pet fica ausente. Só muda o Pet. */
export const PET_AWAY_AFTER_MS = 5 * 60_000;

/** `null`: o sistema não informa a ociosidade, então ninguém é dado como ausente. */
export function isPetAway(idleMs: number | null): boolean {
  return idleMs !== null && idleMs >= PET_AWAY_AFTER_MS;
}

/**
 * Humor transitório do PET. O `sadToken` identifica o evento triste atual: só o
 * timeout do token vigente apaga o sad, então um evento novo substitui o timer
 * anterior sem que o timeout antigo derrube o novo.
 */
export interface PetTransientMood {
  sad: boolean;
  sadToken: number;
  /**
   * Maior geração de sala já vista ativa. Eventos tristes de gerações menores
   * são atrasos da sala anterior e não podem mexer no humor da sala atual.
   */
  activeGeneration: number | null;
}

export type PetTransientMoodEvent =
  | { type: 'sad'; generation?: number | null }
  | { type: 'sad-timeout'; token: number }
  | { type: 'room-state'; active: boolean; generation?: number | null };

export function initialPetTransientMood(): PetTransientMood {
  return { sad: false, sadToken: 0, activeGeneration: null };
}

/** Um evento de geração anterior à ativa é atrasado e deve ser ignorado. */
export function isStalePetGeneration(
  generation: number | null | undefined,
  activeGeneration: number | null,
): boolean {
  return typeof generation === 'number' && activeGeneration !== null && generation < activeGeneration;
}

export function reducePetTransientMood(
  state: PetTransientMood,
  event: PetTransientMoodEvent,
): PetTransientMood {
  switch (event.type) {
    case 'sad': {
      if (isStalePetGeneration(event.generation, state.activeGeneration)) return state;
      // Um evento triste de geração mais nova (sala nova, antes do snapshot)
      // também sobe o piso: o snapshot atrasado da mesma sala não o apaga.
      const activeGeneration = typeof event.generation === 'number'
        ? Math.max(event.generation, state.activeGeneration ?? event.generation)
        : state.activeGeneration;
      return { ...state, sad: true, sadToken: state.sadToken + 1, activeGeneration };
    }
    case 'sad-timeout':
      return event.token === state.sadToken ? { ...state, sad: false } : state;
    case 'room-state': {
      if (!event.active || typeof event.generation !== 'number') return state;
      if (state.activeGeneration !== null && event.generation <= state.activeGeneration) return state;
      // Sala nova confirmada: o adeus da anterior não pode continuar visível.
      return { ...state, activeGeneration: event.generation, sad: false, sadToken: state.sadToken + 1 };
    }
  }
}

export interface PetMoodFlags {
  reconnecting: boolean;
  sad: boolean;
  surprised: boolean;
  hovered: boolean;
  sharing: boolean;
  away: boolean;
}

/** Prioridade do humor: reconexão e tristeza vêm antes de surpresa, hover, live etc. */
export function resolvePetMood(flags: PetMoodFlags): PetMood {
  if (flags.reconnecting || flags.sad) return 'sad';
  if (flags.surprised) return 'surprise';
  if (flags.hovered) return 'alert';
  if (flags.sharing) return 'active';
  if (flags.away) return 'away';
  return 'idle';
}
