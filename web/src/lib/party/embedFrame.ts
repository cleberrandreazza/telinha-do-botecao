import type { VideoFitMode } from '../videoFit.ts';

/** Altura das faixas que YouTube e Vimeo desenham por cima do vídeo (título no topo, marca embaixo). */
export const EMBED_OVERLAY_PAD_PX = 80;

export interface EmbedFrameBox {
  left: number;
  top: number;
  width: number;
  height: number;
  /** Só em Esticar: escala a partir do centro. */
  scaleX: number;
  scaleY: number;
}

/**
 * Caixa do iframe para o vídeo ocupar a área e as faixas do site caírem fora dela.
 * O iframe tem a largura exata do vídeo e sobra `pad` em cima e embaixo, que a área recorta:
 * por isso não é preciso tapar a marca com tarjas.
 */
export function embedFrameBox(
  width: number,
  height: number,
  fit: VideoFitMode['id'] = 'contain',
  aspect = 16 / 9,
  pad = EMBED_OVERLAY_PAD_PX,
): EmbedFrameBox {
  if (!(width > 0) || !(height > 0)) return { left: 0, top: 0, width: Math.max(0, width), height: Math.max(0, height), scaleX: 1, scaleY: 1 };
  const ratio = Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9;
  const videoWidth = fit === 'cover' ? Math.max(width, height * ratio) : Math.min(width, height * ratio);
  const videoHeight = videoWidth / ratio;
  const frameHeight = Math.max(height, videoHeight) + pad * 2;
  return {
    left: Math.round((width - videoWidth) / 2),
    top: Math.round((height - frameHeight) / 2),
    width: Math.round(videoWidth),
    height: Math.round(frameHeight),
    scaleX: fit === 'fill' ? width / videoWidth : 1,
    scaleY: fit === 'fill' ? height / videoHeight : 1,
  };
}
