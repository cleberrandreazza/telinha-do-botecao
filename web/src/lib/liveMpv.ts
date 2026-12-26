/**
 * Live no mpv atrás do WebView2: regras puras, sem React nem Tauri.
 * O vídeo fica numa janela nativa; a página só deixa o retângulo transparente.
 */

/** Chave do localStorage. Sem valor ou com `on`, o recurso fica ligado no desktop. */
export const LIVE_MPV_KEY = 'telinha-live-mpv';

/** Só no app desktop. Ligado por padrão; só o valor `off` desliga. */
export function liveMpvEnabled(
  desktop: boolean,
  storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage,
): boolean {
  if (!desktop) return false;
  try {
    return storage?.getItem(LIVE_MPV_KEY) !== 'off';
  } catch {
    return true;
  }
}

/** Resposta de `live_mpv_status`. `width` e `height` acima de zero quer dizer que há imagem. */
export interface LiveMpvStatus {
  sharerId: string;
  width: number;
  height: number;
  fps: number;
  /** Bits de vídeo por segundo entregues ao mpv. */
  bitrate: number;
  dropped: number;
  queued: number;
  hwdec: string;
}

export interface LiveMpvShowInput {
  enabled: boolean;
  compact: boolean;
  zoom: number;
  paused: boolean;
  slots: number;
}

/** Mini player, zoom, pausa e grade com mais de uma live ficam no `<video>`. */
export function liveMpvCanShow(input: LiveMpvShowInput): boolean {
  return input.enabled && !input.compact && input.zoom === 1 && !input.paused && input.slots === 1;
}

export type LiveMpvRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

/** Converte o retângulo CSS em pixels físicos. */
export function liveMpvSurface(rect: LiveMpvRect, scale: number): LiveMpvRect {
  return {
    x: rect.x * scale,
    y: rect.y * scale,
    width: rect.width * scale,
    height: rect.height * scale,
  };
}

export function liveMpvHasPicture(status: LiveMpvStatus | null | undefined): boolean {
  return !!status && status.width > 0 && status.height > 0;
}
