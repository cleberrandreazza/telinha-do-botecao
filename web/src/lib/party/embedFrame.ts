import type { VideoFitMode } from '../videoFit.ts';

/** Altura das faixas que YouTube e Vimeo desenham por cima do vídeo (título no topo, marca embaixo). */
export const EMBED_OVERLAY_PAD_PX = 80;

/** Folga que esconde também a legenda, enquanto o site mostra os botões dele na mesma faixa. */
export const EMBED_CAPTION_PAD_PX = 200;

export interface EmbedFrameBox {
  left: number;
  top: number;
  width: number;
  height: number;
  /** Escala a partir do centro: Esticar e qualidade escolhida (iframe desenhado em outro tamanho). */
  scaleX: number;
  scaleY: number;
}

/**
 * Caixa do iframe para o vídeo ocupar a área e as faixas do site caírem fora dela.
 * O iframe tem a largura exata do vídeo e sobra `pad` em cima e embaixo, que a área recorta:
 * por isso não é preciso tapar a marca com tarjas.
 * Com `renderHeight` o vídeo é desenhado nessa altura e escalado: o YouTube escolhe a qualidade por ela.
 */
export function embedFrameBox(
  width: number,
  height: number,
  fit: VideoFitMode['id'] = 'contain',
  aspect = 16 / 9,
  pad = EMBED_OVERLAY_PAD_PX,
  renderHeight = 0,
): EmbedFrameBox {
  if (!(width > 0) || !(height > 0)) return { left: 0, top: 0, width: Math.max(0, width), height: Math.max(0, height), scaleX: 1, scaleY: 1 };
  const ratio = Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9;
  const videoWidth = fit === 'cover' ? Math.max(width, height * ratio) : Math.min(width, height * ratio);
  const videoHeight = videoWidth / ratio;
  const zoom = renderHeight > 0 ? videoHeight / renderHeight : 1;
  const frameWidth = videoWidth / zoom;
  // A folga é das faixas do site, que têm tamanho fixo em pixels do iframe.
  const frameHeight = Math.max(height, videoHeight) / zoom + pad * 2;
  return {
    left: Math.round((width - frameWidth) / 2),
    top: Math.round((height - frameHeight) / 2),
    width: Math.round(frameWidth),
    height: Math.round(frameHeight),
    scaleX: (fit === 'fill' ? width / videoWidth : 1) * zoom,
    scaleY: (fit === 'fill' ? height / videoHeight : 1) * zoom,
  };
}
