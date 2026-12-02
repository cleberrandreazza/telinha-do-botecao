export const PLAYBACK_RENDER_FAILURE_MS = 4000;
export const PLAYBACK_RENDER_FAILURE_MIN_FRAMES = 30;

/** Decoder já recebeu muitos quadros, mas o elemento segue sem metadata de vídeo. */
export function playbackRenderFailure(
  readyState: number,
  framesDecoded: number | null,
  elapsedMs: number,
): boolean {
  return elapsedMs >= PLAYBACK_RENDER_FAILURE_MS
    && (framesDecoded ?? 0) > PLAYBACK_RENDER_FAILURE_MIN_FRAMES
    && readyState < 2;
}

/** Conectado e decodificando, mas o elemento não apresenta quadro. */
export interface PlaybackProbe {
  connectionState: string | null;
  decodedFps: number | null;
  presentedFps: number | null;
  currentTime: number;
  previousCurrentTime: number;
  readyState: number;
  videoWidth: number;
  paused: boolean;
  /** Faixa de vídeo ao vivo no elemento, mesmo sem estatística do decoder. */
  liveVideo?: boolean;
}

export function playbackNotPresented(probe: PlaybackProbe): boolean {
  if (probe.paused) return false;
  if (probe.connectionState && probe.connectionState !== 'connected') return false;
  const elementEmpty = probe.readyState === 0 || probe.videoWidth === 0;
  const clockStuck = probe.currentTime === probe.previousCurrentTime;
  if (!elementEmpty || !clockStuck) return false;
  if (probe.presentedFps != null && probe.presentedFps > 0) return false;
  // Faixa ao vivo sem quadro decodificado ainda não é falha: trocar o
  // srcObject nesse momento tira o stream original e o <video> fica preto.
  return (probe.decodedFps ?? 0) > 0;
}

/** Quadro de verdade no elemento. Conexão e FPS decodificado não bastam. */
export function playbackPresented(probe: PlaybackProbe): boolean {
  if (probe.paused) return false;
  if (probe.readyState < 2 || probe.videoWidth <= 0) return false;
  return probe.currentTime > probe.previousCurrentTime;
}

/** Duas tentativas de religar o vídeo; a terceira avisa. */
export function playbackRepair(attempts: number): 'rebind' | 'warn' {
  return attempts < 2 ? 'rebind' : 'warn';
}
