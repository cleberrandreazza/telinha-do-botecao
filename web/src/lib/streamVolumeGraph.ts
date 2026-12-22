import { loadVoiceSettings, VOICE_SETTINGS_EVENT, voicePercentToGain } from './voiceSettings.ts';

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
  /** Escuta do áudio antes do ganho (mudo/volume não interferem). Só no grafo do filme. */
  createAnalyser?: () => AnalyserNode | null;
};

// ── Normalização de volume ────────────────────────────────────────
// Cada live chega num nível diferente (jogo, música, microfone). Um controle automático
// de ganho leva o nível médio de todas para perto do mesmo alvo, antes do volume escolhido.

/** Alvo do nível médio (RMS): −20 dBFS. */
export const LOUDNESS_TARGET_RMS = 0.1;
/** Abaixo disso (≈ −50 dBFS) é silêncio ou ruído: o ganho não muda, para não amplificar chiado. */
export const LOUDNESS_SILENCE_RMS = 0.003;
export const NORMALIZE_GAIN_MIN = 0.25;
export const NORMALIZE_GAIN_MAX = 4;
/** Abaixa rápido quando a live vem alta; sobe devagar quando vem baixa (sem "bombear"). */
const NORMALIZE_DOWN_MS = 400;
const NORMALIZE_UP_MS = 4000;

/** Próximo ganho de normalização a partir do RMS medido no intervalo `dtMs`. */
export function nextNormalizeGain(current: number, rms: number, dtMs: number): number {
  if (!Number.isFinite(rms) || rms < LOUDNESS_SILENCE_RMS || dtMs <= 0) return current;
  const desired = Math.min(NORMALIZE_GAIN_MAX, Math.max(NORMALIZE_GAIN_MIN, LOUDNESS_TARGET_RMS / rms));
  const tau = desired < current ? NORMALIZE_DOWN_MS : NORMALIZE_UP_MS;
  const alpha = 1 - Math.exp(-dtMs / tau);
  return current + (desired - current) * alpha;
}

/** Volume geral do app ("Volume de saída" da voz), 0–2. Vale para voz e lives. */
export function outputMasterGain(): number {
  try {
    return voicePercentToGain(loadVoiceSettings().outputVolume);
  } catch {
    return 1;
  }
}

function outputDeviceId(): string {
  try {
    return loadVoiceSettings().outputDeviceId || 'default';
  } catch {
    return 'default';
  }
}

function softCompressor(node: DynamicsCompressorNode): void {
  node.threshold.setValueAtTime(-18, 0);
  node.knee.setValueAtTime(12, 0);
  node.ratio.setValueAtTime(3, 0);
  node.attack.setValueAtTime(0.003, 0);
  node.release.setValueAtTime(0.15, 0);
}

/** Limitador no fim da cadeia: o reforço da normalização e o volume até 200% não estouram. */
function limiter(node: DynamicsCompressorNode): void {
  node.threshold.setValueAtTime(-3, 0);
  node.knee.setValueAtTime(0, 0);
  node.ratio.setValueAtTime(20, 0);
  node.attack.setValueAtTime(0.001, 0);
  node.release.setValueAtTime(0.1, 0);
}

const elementGraphs = new WeakMap<HTMLMediaElement, StreamVolumeGraph>();

/** Volume do filme até 200%, no mesmo grafo das lives. O elemento só pode entrar no grafo uma vez. */
export function createElementVolumeGraph(media: HTMLMediaElement): StreamVolumeGraph | null {
  const existing = elementGraphs.get(media);
  if (existing) return existing;
  if (typeof AudioContext === 'undefined') return null;
  const ctx = new AudioContext();
  let source: MediaElementAudioSourceNode;
  try {
    source = ctx.createMediaElementSource(media);
  } catch {
    void ctx.close();
    return null;
  }
  const gainNode = ctx.createGain();
  const limitNode = ctx.createDynamicsCompressor();
  limiter(limitNode);
  source.connect(gainNode);
  gainNode.connect(limitNode);
  limitNode.connect(ctx.destination);
  media.volume = 1;

  let forceMuted = false;
  let targetGain = 1;
  let master = outputMasterGain();
  const apply = () => {
    gainNode.gain.setValueAtTime(forceMuted ? 0 : clampStreamGain(targetGain) * master, ctx.currentTime);
  };
  const onVoiceSettings = () => {
    master = outputMasterGain();
    apply();
  };
  if (typeof window !== 'undefined') window.addEventListener(VOICE_SETTINGS_EVENT, onVoiceSettings);
  apply();

  const analysers = new Set<AnalyserNode>();
  const graph: StreamVolumeGraph = {
    createAnalyser: () => {
      try {
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 2048;
        analyser.smoothingTimeConstant = 0;
        source.connect(analyser);
        analysers.add(analyser);
        return analyser;
      } catch {
        return null;
      }
    },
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
      elementGraphs.delete(media);
      if (typeof window !== 'undefined') window.removeEventListener(VOICE_SETTINGS_EVENT, onVoiceSettings);
      source.disconnect();
      gainNode.disconnect();
      limitNode.disconnect();
      for (const analyser of analysers) analyser.disconnect();
      analysers.clear();
      void ctx.close();
    },
  };
  elementGraphs.set(media, graph);
  return graph;
}

export function createStreamVolumeGraph(stream: MediaStream): StreamVolumeGraph | null {
  if (stream.getAudioTracks().length === 0) return null;
  if (typeof AudioContext === 'undefined') return null;

  const ctx = new AudioContext();
  const source = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 2048;
  const normalizeNode = ctx.createGain();
  const gainNode = ctx.createGain();
  const compressor = ctx.createDynamicsCompressor();
  softCompressor(compressor);
  const limitNode = ctx.createDynamicsCompressor();
  limiter(limitNode);
  source.connect(analyser);
  source.connect(normalizeNode);
  normalizeNode.connect(gainNode);
  gainNode.connect(compressor);
  compressor.connect(limitNode);
  limitNode.connect(ctx.destination);

  let forceMuted = false;
  let targetGain = DEFAULT_LIVE_STREAM_GAIN;
  let master = outputMasterGain();
  let normalize = 1;

  const apply = () => {
    const value = forceMuted ? 0 : clampStreamGain(targetGain) * master;
    gainNode.gain.setValueAtTime(value, ctx.currentTime);
  };

  const applySink = () => {
    const sinkable = ctx as AudioContext & { setSinkId?: (id: string) => Promise<void> };
    if (typeof sinkable.setSinkId !== 'function') return;
    const id = outputDeviceId();
    void sinkable.setSinkId(id === 'default' ? '' : id).catch(() => undefined);
  };

  const onVoiceSettings = () => {
    master = outputMasterGain();
    apply();
    applySink();
  };
  if (typeof window !== 'undefined') window.addEventListener(VOICE_SETTINGS_EVENT, onVoiceSettings);

  const samples = new Float32Array(analyser.fftSize);
  const NORMALIZE_TICK_MS = 100;
  const timer = setInterval(() => {
    if (ctx.state !== 'running') return;
    analyser.getFloatTimeDomainData(samples);
    let sum = 0;
    for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i];
    const rms = Math.sqrt(sum / samples.length);
    const next = nextNormalizeGain(normalize, rms, NORMALIZE_TICK_MS);
    if (Math.abs(next - normalize) > 0.001) {
      normalize = next;
      normalizeNode.gain.setTargetAtTime(normalize, ctx.currentTime, 0.05);
    }
  }, NORMALIZE_TICK_MS);

  apply();
  applySink();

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
      clearInterval(timer);
      if (typeof window !== 'undefined') window.removeEventListener(VOICE_SETTINGS_EVENT, onVoiceSettings);
      source.disconnect();
      analyser.disconnect();
      normalizeNode.disconnect();
      gainNode.disconnect();
      compressor.disconnect();
      limitNode.disconnect();
      void ctx.close();
    },
  };
}
