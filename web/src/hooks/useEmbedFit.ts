import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { EMBED_OVERLAY_PAD_PX, embedFrameBox } from '../lib/party/embedFrame';
import { nextVideoFitIndex, videoFitAt } from '../lib/videoFit';

/**
 * Enquadramento do iframe (YouTube e Vimeo): mesmo ciclo Ajustar → Preencher → Esticar dos filmes.
 * Com legenda ligada o iframe perde a folga: o site desenha a legenda no pé do iframe, e a folga
 * que esconde a marca cortaria a legenda junto.
 */
export function useEmbedFit(mountRef: RefObject<HTMLElement>, aspect = 16 / 9, captionsOn = false) {
  const [index, setIndex] = useState(0);
  const mode = videoFitAt(index);
  const wanted = useRef({ fit: mode.id, aspect, pad: EMBED_OVERLAY_PAD_PX });
  wanted.current = { fit: mode.id, aspect, pad: captionsOn ? 0 : EMBED_OVERLAY_PAD_PX };

  /** Reaplica no iframe atual. O site recria ou redimensiona o iframe por conta própria. */
  const apply = useCallback(() => {
    const mount = mountRef.current;
    const frame = mount?.querySelector('iframe');
    if (!mount || !frame) return;
    const box = embedFrameBox(mount.clientWidth, mount.clientHeight, wanted.current.fit, wanted.current.aspect, wanted.current.pad);
    const sized = box.width > 0 && box.height > 0;
    Object.assign(frame.style, {
      position: 'absolute',
      border: '0',
      zIndex: '0',
      pointerEvents: 'none',
      maxWidth: 'none',
      maxHeight: 'none',
      left: `${box.left}px`,
      top: `${box.top}px`,
      width: sized ? `${box.width}px` : '100%',
      height: sized ? `${box.height}px` : '100%',
      transform: box.scaleX === 1 && box.scaleY === 1 ? '' : `scale(${box.scaleX}, ${box.scaleY})`,
    });
  }, [mountRef]);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(apply);
    observer.observe(mount);
    return () => observer.disconnect();
  }, [mountRef, apply]);
  useEffect(apply, [apply, mode.id, aspect, captionsOn]);

  const cycle = useCallback(() => setIndex((current) => nextVideoFitIndex(current)), []);
  return { mode, cycle, apply };
}
