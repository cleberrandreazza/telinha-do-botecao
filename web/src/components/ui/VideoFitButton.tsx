import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  applyVideoObjectFit,
  nextVideoFitIndex,
  videoFitAt,
  videoFitIndexInEffect,
  videoFitLabel,
  type AutoVideoFit,
  type VideoFitId,
} from '../../lib/videoFit';
import { PlayerButton } from './PlayerButton';

/**
 * Ciclo Ajustar (`contain`) → Preencher (`cover`) → Esticar (`fill`).
 * O `object-fit` vai no `<video>` passado — no video.js, o `<video>` interno.
 * `auto` é o enquadramento inicial até a pessoa clicar; `onMode` avisa o modo em vigor.
 */
export function useVideoFit(
  video: HTMLVideoElement | null,
  auto?: AutoVideoFit,
  onMode?: (id: VideoFitId) => void,
) {
  // null = a pessoa ainda não escolheu: vale o automático.
  const [chosen, setChosen] = useState<number | null>(null);
  const index = videoFitIndexInEffect(auto, chosen);
  const mode = videoFitAt(index);

  useLayoutEffect(() => {
    if (!video) return;
    applyVideoObjectFit(video, mode.objectFit);
  }, [video, mode]);

  const onModeRef = useRef(onMode);
  onModeRef.current = onMode;
  useEffect(() => {
    onModeRef.current?.(mode.id);
  }, [mode.id]);

  const cycle = useCallback(() => {
    setChosen(nextVideoFitIndex(index));
  }, [index]);

  return { mode, cycle, label: videoFitLabel(mode) };
}

/** Botão de 36px da barra do player, com o mesmo HoverHint dos outros controles. */
export function VideoFitButton({
  video,
  auto,
  onMode,
}: {
  video: HTMLVideoElement | null;
  auto?: AutoVideoFit;
  onMode?: (id: VideoFitId) => void;
}) {
  const { mode, cycle, label } = useVideoFit(video, auto, onMode);
  return <PlayerButton icon={mode.icon} label={label} variant="ghost" onClick={cycle} />;
}
