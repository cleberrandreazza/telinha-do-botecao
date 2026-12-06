import { useCallback, useLayoutEffect, useState } from 'react';
import { applyVideoObjectFit, nextVideoFitIndex, videoFitAt, videoFitLabel } from '../../lib/videoFit';
import { PlayerButton } from './PlayerButton';

/**
 * Ciclo Ajustar (`contain`) → Preencher (`cover`) → Esticar (`fill`).
 * O `object-fit` vai no `<video>` passado — no video.js, o `<video>` interno.
 */
export function useVideoFit(video: HTMLVideoElement | null) {
  const [index, setIndex] = useState(0);
  const mode = videoFitAt(index);

  useLayoutEffect(() => {
    if (!video) return;
    applyVideoObjectFit(video, mode.objectFit);
  }, [video, mode]);

  const cycle = useCallback(() => {
    setIndex((current) => nextVideoFitIndex(current));
  }, []);

  return { mode, cycle, label: videoFitLabel(mode) };
}

/** Botão de 36px da barra do player, com o mesmo HoverHint dos outros controles. */
export function VideoFitButton({ video }: { video: HTMLVideoElement | null }) {
  const { mode, cycle, label } = useVideoFit(video);
  return <PlayerButton icon={mode.icon} label={label} variant="ghost" onClick={cycle} />;
}
