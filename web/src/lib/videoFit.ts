/** Enquadramento do `<video>`. O ciclo começa em Ajustar (`contain`). */
export const VIDEO_FIT_MODES = [
  { id: 'contain', label: 'Ajustar', icon: 'fit_screen', objectFit: 'contain' },
  { id: 'cover', label: 'Preencher', icon: 'crop', objectFit: 'cover' },
  { id: 'fill', label: 'Esticar', icon: 'aspect_ratio', objectFit: 'fill' },
] as const;

export type VideoFitMode = (typeof VIDEO_FIT_MODES)[number];
export type VideoObjectFit = VideoFitMode['objectFit'];

const FIT_CLASS_NAMES = ['object-contain', 'object-cover', 'object-fill'] as const;

export function videoFitAt(index: number): VideoFitMode {
  const length = VIDEO_FIT_MODES.length;
  const safe = ((index % length) + length) % length;
  return VIDEO_FIT_MODES[safe] ?? VIDEO_FIT_MODES[0];
}

export function nextVideoFitIndex(index: number): number {
  return (index + 1) % VIDEO_FIT_MODES.length;
}

export function videoFitLabel(mode: VideoFitMode): string {
  return `Enquadramento: ${mode.label}`;
}

/** Grava `object-fit` no próprio `<video>`, inclusive no elemento interno do video.js. */
export function applyVideoObjectFit(video: HTMLVideoElement, objectFit: VideoObjectFit): void {
  video.classList.remove(...FIT_CLASS_NAMES);
  video.style.objectFit = objectFit;
}
