/**
 * Estado confirmado da sala que libera a janela nativa do PET.
 *
 * Só uma entrada confirmada (`room-created` / `room-joined`) ativa. Uma Home
 * transitória no começo da restauração de sessão não é saída; uma saída
 * explícita (sair, resetar, ser expulso, cancelar reconexão) é.
 */
export interface PetRoomActivation {
  active: boolean;
  restoring: boolean;
}

export type PetRoomActivationEvent =
  // `roomCode` identifica a sala confirmada: o App usa para não manter a mesma
  // geração ao trocar direto da sala A para a B (o redutor só olha `type`).
  | { type: 'room-confirmed'; roomCode?: string }
  | { type: 'room-exited' }
  | { type: 'restore-started' }
  | { type: 'screen-changed'; screen: 'home' | 'room' };

export function initialPetRoomActivation(): PetRoomActivation {
  return { active: false, restoring: false };
}

export function reducePetRoomActivation(
  state: PetRoomActivation,
  event: PetRoomActivationEvent,
): PetRoomActivation {
  switch (event.type) {
    case 'room-confirmed':
      return { active: true, restoring: false };
    case 'room-exited':
      return { active: false, restoring: false };
    case 'restore-started':
      return state.restoring ? state : { ...state, restoring: true };
    case 'screen-changed':
      // Home durante a restauração é transitória; fora dela funciona como
      // uma saída de segurança mesmo se o evento de saída não chegar.
      if (event.screen === 'home' && !state.restoring && state.active) {
        return { active: false, restoring: false };
      }
      return state;
  }
}

/** Só grava no Rust quando o estado confirmado muda (ou quando é forçado). */
export function petRoomActivationCommand(current: boolean, next: boolean): boolean | null {
  return current === next ? null : next;
}
