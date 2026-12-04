/** Último estado dos painéis da sala, guardado nesta máquina e reaplicado ao entrar. */
export interface RoomPanelsState {
  /** Lista "Na sala" recolhida. */
  leftCollapsed: boolean;
  /** Chat recolhido (só a faixa estreita). */
  chatCollapsed: boolean;
}

export const ROOM_PANELS_KEY = 'botecao-room-panels';

export const DEFAULT_ROOM_PANELS: RoomPanelsState = { leftCollapsed: false, chatCollapsed: false };

export function normalizeRoomPanels(raw: unknown): RoomPanelsState {
  const source = raw && typeof raw === 'object' ? (raw as Partial<RoomPanelsState>) : {};
  return {
    leftCollapsed: typeof source.leftCollapsed === 'boolean' ? source.leftCollapsed : DEFAULT_ROOM_PANELS.leftCollapsed,
    chatCollapsed: typeof source.chatCollapsed === 'boolean' ? source.chatCollapsed : DEFAULT_ROOM_PANELS.chatCollapsed,
  };
}

export function loadRoomPanels(storage: Pick<Storage, 'getItem'> | null = safeStorage()): RoomPanelsState {
  try {
    const raw = storage?.getItem(ROOM_PANELS_KEY);
    return raw ? normalizeRoomPanels(JSON.parse(raw)) : { ...DEFAULT_ROOM_PANELS };
  } catch {
    return { ...DEFAULT_ROOM_PANELS };
  }
}

export function saveRoomPanels(state: RoomPanelsState, storage: Pick<Storage, 'setItem'> | null = safeStorage()) {
  try {
    storage?.setItem(ROOM_PANELS_KEY, JSON.stringify(normalizeRoomPanels(state)));
  } catch {
    // armazenamento bloqueado ou cheio: a sala continua funcionando sem lembrar
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** Mesmo corte do `lg:` do Tailwind: daqui para cima o chat fica fixo na lateral. */
export const WIDE_ROOM_QUERY = '(min-width: 1024px)';

/**
 * O chat está na frente da pessoa? Na tela larga é a coluna lateral aberta (nem recolhida,
 * nem escondida pelo modo teatro); na estreita, o painel por cima. Mensagem que chega com o
 * chat visível não conta como não lida, e o contador zera quando ele aparece.
 */
export function chatIsVisible(wide: boolean, railCollapsed: boolean, overlayOpen: boolean): boolean {
  return wide ? !railCollapsed : overlayOpen;
}
