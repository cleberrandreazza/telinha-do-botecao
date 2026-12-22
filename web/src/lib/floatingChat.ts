/** Medidas do chat flutuante da sala (px). */
export const CHAT_ICON_PX = 44;
export const CHAT_CARD_WIDTH = 340;
export const CHAT_CARD_HEIGHT = 440;
export const CHAT_EDGE_PX = 12;
/** Altura da barra do player mais folga: o chat fica acima dela. */
export const CHAT_ABOVE_BAR_PX = 88;
/** Abaixo disto o chat aberto ocupa a tela inteira. */
export const CHAT_FULL_BELOW_PX = 640;
/** Topo livre para o cabeçalho do player. */
const TOP_CLEARANCE_PX = 64;

export interface FloatingChatInput {
  area: { width: number; height: number };
  /** A barra do player está na borda de baixo desta área. */
  aboveBar: boolean;
  /** Largura do painel Fila/Pessoas aberto à direita; 0 sem painel. */
  sidePanel: number;
}

export interface FloatingChatLayout {
  full: boolean;
  right: number;
  bottom: number;
  width: number;
  height: number;
  /** O chat aberto cabe ao lado do painel. Se não, abrir um fecha o outro. */
  fitsBesidePanel: boolean;
  /** Com o painel cobrindo quase tudo, não sobra lugar nem para o ícone. */
  iconFits: boolean;
}

export function floatingChatLayout({ area, aboveBar, sidePanel }: FloatingChatInput): FloatingChatLayout {
  const bottom = aboveBar ? CHAT_ABOVE_BAR_PX : CHAT_EDGE_PX;
  const free = area.width - sidePanel;
  if (area.width < CHAT_FULL_BELOW_PX) {
    return {
      full: true,
      right: sidePanel + CHAT_EDGE_PX,
      bottom,
      width: area.width,
      height: area.height,
      fitsBesidePanel: false,
      iconFits: free >= CHAT_ICON_PX + CHAT_EDGE_PX * 2,
    };
  }
  return {
    full: false,
    right: sidePanel + CHAT_EDGE_PX,
    bottom,
    width: CHAT_CARD_WIDTH,
    height: Math.max(240, Math.min(CHAT_CARD_HEIGHT, area.height - bottom - TOP_CLEARANCE_PX)),
    fitsBesidePanel: free >= CHAT_CARD_WIDTH + CHAT_EDGE_PX * 2,
    iconFits: free >= CHAT_ICON_PX + CHAT_EDGE_PX * 2,
  };
}
