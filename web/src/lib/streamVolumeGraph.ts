/** Ganho máximo do slider do player assistido (200%). */
export const STREAM_VIEWER_GAIN_MAX = 2;

/** Volume ao abrir uma live no palco (50%). */
export const DEFAULT_LIVE_STREAM_GAIN = 0.5;

export function clampStreamGain(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(STREAM_VIEWER_GAIN_MAX, Math.max(0, value));
}

export function gainToPercent(gain: number): number {
  return Math.round(clampStreamGain(gain) * 100);
}

export function percentToGain(percent: number): number {
  return clampStreamGain(percent / 100);
}

export function volumeSliderFillPercent(gain: number, gainMax: number): number {
  const capped = Math.min(gainMax, Math.max(0, gain));
  return (capped / gainMax) * 100;
}

/** Cor da faixa preenchida: cor do tema (primária) até 100% e âmbar acima quando gainMax > 1. */
export function volumeSliderTrackStyle(gain: number, gainMax: number): string {
  const fill = volumeSliderFillPercent(gain, gainMax);
  const neutral = 'rgb(var(--c-overlay) / 0.35)';
  const emerald = 'rgb(var(--c-primary-container))';
  const amber = 'rgb(var(--c-tertiary-container))';
  const marker = gainMax > 1
    ? `, linear-gradient(to right, transparent calc(50% - 1px), rgb(var(--c-overlay) / 0.45) calc(50% - 1px), rgb(var(--c-overlay) / 0.45) calc(50% + 1px), transparent calc(50% + 1px))`
    : '';
  if (gainMax <= 1 || fill <= 50) {
    return `linear-gradient(to right, ${emerald} ${fill}%, ${neutral} ${fill}%)${marker}`;
  }
  return `linear-gradient(to right, ${emerald} 50%, ${amber} ${fill}%, ${neutral} ${fill}%)${marker}`;
}

/**
 * Com o grafo WebAudio ativo, o som sai só por ele: o `<video>` fica sempre mudo.
 * Desmutar o elemento junto com o grafo toca a mesma faixa duas vezes (áudio duplicado).
 */
export function videoElementMuted(hasGraph: boolean, playbackMuted: boolean): boolean {
  return hasGraph ? true : playbackMuted;
}

export type StreamVolumeGraph = {
  setGain: (gain: number) => void;
  setForceMuted: (muted: boolean) => void;
  effectiveGain: () => number;
  resume: () => Promise<void>;
  destroy: () => void;
};

function softCompressor(node: DynamicsCompressorNode): void {
  node.threshold.setValueAtTime(-18, 0);
  node.knee.setValueAtTime(12, 0);
  node.ratio.setValueAtTime(3, 0);
  node.attack.setValueAtTime(0.003, 0);
  node.release.setValueAtTime(0.15, 0);
}

export function createStreamVolumeGraph(stream: MediaStream): StreamVolumeGraph | null {
  if (stream.getAudioTracks().length === 0) return null;
  if (typeof AudioContext === 'undefined') return null;

  const ctx = new AudioContext();
  const source = ctx.createMediaStreamSource(stream);
  const gainNode = ctx.createGain();
  const compressor = ctx.createDynamicsCompressor();
  softCompressor(compressor);
  source.connect(gainNode);
  gainNode.connect(compressor);
  compressor.connect(ctx.destination);

  let forceMuted = false;
  let targetGain = DEFAULT_LIVE_STREAM_GAIN;

  const apply = () => {
    gainNode.gain.setValueAtTime(forceMuted ? 0 : clampStreamGain(targetGain), ctx.currentTime);
  };

  apply();

  return {
    setGain: (gain) => {
      targetGain = gain;
      apply();
    },
    setForceMuted: (muted) => {
      forceMuted = muted;
      apply();
    },
    effectiveGain: () => (forceMuted ? 0 : clampStreamGain(targetGain)),
    resume: async () => {
      if (ctx.state === 'suspended') await ctx.resume();
    },
    destroy: () => {
      source.disconnect();
      gainNode.disconnect();
      compressor.disconnect();
      void ctx.close();
    },
  };
}