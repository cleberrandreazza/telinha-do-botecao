/**
 * Ciclo de vida da saída de uma janela do PET.
 *
 * Cada saída recebe um bilhete `{ request, id }`:
 * - `request` identifica o pedido do PET (versão da transição). Uma animação
 *   antiga nunca finaliza um pedido mais novo.
 * - `id` identifica a tentativa. Reabrir e fechar de novo cria outro `id`, então
 *   a conclusão atrasada da tentativa anterior é descartada.
 */
export interface PetExitTicket {
  request: number;
  id: number;
}

export interface PetExitState {
  nextId: number;
  active: PetExitTicket | null;
  completedId: number | null;
}

export interface PetExitStart {
  state: PetExitState;
  ticket: PetExitTicket | null;
  /** Precisa rodar a animação de saída. */
  animate: boolean;
  /** Já está fechado: a conclusão deve ser informada imediatamente. */
  complete: boolean;
}

export interface PetExitCompletion {
  state: PetExitState;
  completed: boolean;
}

export function createPetExitState(): PetExitState {
  return { nextId: 0, active: null, completedId: null };
}

/**
 * Pede a saída de uma transição. Uma tentativa ativa do mesmo pedido é mantida
 * (nunca reiniciada); de um pedido anterior é descartada, porque uma animação
 * antiga não pode finalizar um pedido mais novo do PET. Sem animação
 * necessária, o bilhete já volta concluído, mesmo que houvesse uma tentativa
 * antiga pendente.
 */
export function beginPetExit(
  state: PetExitState,
  request: number,
  needsAnimation: boolean,
): PetExitStart {
  if (state.active && state.active.request === request) {
    return { state, ticket: state.active, animate: true, complete: false };
  }
  const base = state.active ? cancelPetExit(state) : state;
  const ticket: PetExitTicket = { request, id: base.nextId + 1 };
  if (!needsAnimation) {
    // O bilhete continua ativo para o chamador informar a conclusão pelo mesmo
    // caminho de `completePetExit`; repetir o aviso depois é no-op.
    return {
      state: { ...base, nextId: ticket.id, active: ticket },
      ticket,
      animate: false,
      complete: true,
    };
  }
  return {
    state: { ...base, nextId: ticket.id, active: ticket },
    ticket,
    animate: true,
    complete: false,
  };
}

/** Reabriu: a saída pendente deixa de valer. */
export function cancelPetExit(state: PetExitState): PetExitState {
  return state.active ? { ...state, active: null } : state;
}

/**
 * Conclui uma saída somente se o bilhete ainda for o ativo, pertencer ao
 * pedido atual e a transição continuar fechada. Repetir a conclusão é no-op.
 */
export function completePetExit(
  state: PetExitState,
  ticket: PetExitTicket,
  currentRequest: number,
  stillClosed: boolean,
): PetExitCompletion {
  if (!stillClosed) return { state, completed: false };
  if (ticket.request !== currentRequest) return { state, completed: false };
  if (!state.active || state.active.id !== ticket.id) return { state, completed: false };
  if (state.completedId === ticket.id) return { state, completed: false };
  return {
    state: { ...state, active: null, completedId: ticket.id },
    completed: true,
  };
}

export interface PetContentState {
  /** Fora da árvore de acessibilidade e do foco de teclado (`inert`). */
  hidden: boolean;
  /** Recebe clique e foco normalmente. */
  interactive: boolean;
}

/**
 * Estado do conteúdo persistente (a Room) dentro de uma transição do PET.
 * Escondido à espera da revelação (`animateWhen` falso) também não é
 * interativo: a Room só volta ao foco quando está de fato aberta.
 */
export function petContentState(isOpen: boolean, enabled: boolean, animateWhen: boolean): PetContentState {
  const waitingForReveal = enabled && !animateWhen;
  const hidden = !isOpen || waitingForReveal;
  return { hidden, interactive: !hidden };
}

export type PetExitSignal = 'none' | 'presence' | 'controls';

export interface PetExitSignalOptions {
  enabled: boolean;
  /** O conteúdo chegou a ficar visível (`animateWhen` já foi verdadeiro). */
  visible: boolean;
  keepMounted: boolean;
}

/**
 * Como a saída será sinalizada para o App:
 * - `none`: não há nada visível animando; a conclusão pode ser imediata.
 * - `presence`: o `AnimatePresence` avisa no `onExitComplete`.
 * - `controls`: a animação de `controls.start` avisa no `.then`.
 *
 * `keepMounted` não muda o bilhete, só quem entrega a conclusão. Os dois modos
 * passam pelo mesmo `completePetExit`, então um callback atrasado de qualquer
 * um deles é descartado do mesmo jeito.
 */
export function petExitSignal({ enabled, visible, keepMounted }: PetExitSignalOptions): PetExitSignal {
  if (!enabled || !visible) return 'none';
  return keepMounted ? 'controls' : 'presence';
}

export interface PetClosingOverlays {
  joinRoom: boolean;
  settings: boolean;
  profileSettings: boolean;
  desktopPicker: boolean;
  participants: boolean;
}

/**
 * Telas sobrepostas que precisam concluir a saída antes de o PET finalizar.
 * A Room persistente não entra no inventário: ela continua montada (e visível)
 * durante o fechamento, então não existe saída dela para esperar.
 */
export function petClosingOverlayCount(overlays: PetClosingOverlays): number {
  return (
    Number(overlays.joinRoom) +
    Number(overlays.settings) +
    Number(overlays.profileSettings) +
    Number(overlays.desktopPicker) +
    Number(overlays.participants)
  );
}
