export type VoiceInputProfile = 'isolation' | 'studio' | 'custom';

export type CamResolution = '360p' | '720p' | '1080p';
export type CamFps = 15 | 30;

/** Ajustes de hardware da webcam, nas unidades da própria câmera (getCapabilities). Só o que a câmera suporta é guardado/aplicado. */
export interface CamAdjust {
  brightness?: number;
  contrast?: number;
  zoom?: number;
  /** true = foco contínuo; false = manual. */
  autoFocus?: boolean;
}

export const CAM_RESOLUTIONS: Record<CamResolution, { width: number; height: number }> = {
  '360p': { width: 640, height: 360 },
  '720p': { width: 1280, height: 720 },
  '1080p': { width: 1920, height: 1080 },
};

export interface VoiceSettings {
  inputDeviceId: string;
  outputDeviceId: string;
  videoDeviceId: string;
  inputVolume: number;
  outputVolume: number;
  inputProfile: VoiceInputProfile;
  customNoiseSuppression: boolean;
  customEchoCancellation: boolean;
  customAutoGainControl: boolean;
  pttEnabled: boolean;
  /** Com PTT: se true, o ícone do mic fica aberto e o atalho só liga a transmissão. */
  pttKeepMicIconOpen: boolean;
  pttKeybind: string;
  pttReleaseDelayMs: number;
  noAudioWarning: boolean;
  attenuationStrength: number;
  attenuateWhenISpeak: boolean;
  attenuateWhenOthersSpeak: boolean;
  /** Sensibilidade do microfone: automática (acompanha o ruído da sala) ou limite manual. */
  sensitivityAuto: boolean;
  /** Limite manual, em % da barra do medidor (0 a 100). Só vale com `sensitivityAuto` desligado. */
  sensitivityThreshold: number;
  camResolution: CamResolution;
  camFps: CamFps;
  /** Espelha a sua câmera para você, na prévia e na sala (a imagem enviada à sala não é espelhada). */
  camMirror: boolean;
  camAdjust: CamAdjust;
  /** Valores da câmera antes do primeiro ajuste de cada controle: é para onde "Restaurar" volta. */
  camOriginal: CamAdjust;
}

/** Tecla padrão do Push-to-Talk: F8 não costuma ser usada por jogos nem pelo Windows. */
export const DEFAULT_PTT_KEYBIND = 'F8';

export const VOICE_SETTINGS_KEY = 'botecao-voice-settings';

export const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  inputDeviceId: 'default',
  outputDeviceId: 'default',
  videoDeviceId: 'default',
  inputVolume: 100,
  outputVolume: 100,
  inputProfile: 'isolation',
  customNoiseSuppression: true,
  customEchoCancellation: true,
  customAutoGainControl: true,
  pttEnabled: false,
  pttKeepMicIconOpen: true,
  pttKeybind: DEFAULT_PTT_KEYBIND,
  pttReleaseDelayMs: 120,
  noAudioWarning: true,
  attenuationStrength: 0,
  attenuateWhenISpeak: false,
  attenuateWhenOthersSpeak: true,
  sensitivityAuto: true,
  sensitivityThreshold: 30,
  camResolution: '360p',
  camFps: 30,
  camMirror: true,
  camAdjust: {},
  camOriginal: {},
};

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function clampBool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function readProfile(value: unknown): VoiceInputProfile {
  if (value === 'studio' || value === 'custom' || value === 'isolation') return value;
  return DEFAULT_VOICE_SETTINGS.inputProfile;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function normalizeCamAdjust(raw: unknown): CamAdjust {
  const source = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const out: CamAdjust = {};
  const brightness = finiteNumber(source.brightness);
  const contrast = finiteNumber(source.contrast);
  const zoom = finiteNumber(source.zoom);
  if (brightness !== undefined) out.brightness = brightness;
  if (contrast !== undefined) out.contrast = contrast;
  if (zoom !== undefined) out.zoom = zoom;
  if (typeof source.autoFocus === 'boolean') out.autoFocus = source.autoFocus;
  return out;
}

export function normalizeVoiceSettings(raw: Partial<VoiceSettings> | null | undefined): VoiceSettings {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    inputDeviceId: typeof source.inputDeviceId === 'string' && source.inputDeviceId ? source.inputDeviceId : 'default',
    outputDeviceId: typeof source.outputDeviceId === 'string' && source.outputDeviceId ? source.outputDeviceId : 'default',
    videoDeviceId: typeof source.videoDeviceId === 'string' && source.videoDeviceId ? source.videoDeviceId : 'default',
    inputVolume: clampInt(source.inputVolume, 0, 200, DEFAULT_VOICE_SETTINGS.inputVolume),
    outputVolume: clampInt(source.outputVolume, 0, 200, DEFAULT_VOICE_SETTINGS.outputVolume),
    inputProfile: readProfile(source.inputProfile),
    customNoiseSuppression: clampBool(source.customNoiseSuppression, true),
    customEchoCancellation: clampBool(source.customEchoCancellation, true),
    customAutoGainControl: clampBool(source.customAutoGainControl, true),
    pttEnabled: clampBool(source.pttEnabled, false),
    pttKeepMicIconOpen: clampBool(source.pttKeepMicIconOpen, DEFAULT_VOICE_SETTINGS.pttKeepMicIconOpen),
    pttKeybind: typeof source.pttKeybind === 'string' && source.pttKeybind ? source.pttKeybind : DEFAULT_VOICE_SETTINGS.pttKeybind,
    pttReleaseDelayMs: clampInt(source.pttReleaseDelayMs, 0, 1000, DEFAULT_VOICE_SETTINGS.pttReleaseDelayMs),
    noAudioWarning: clampBool(source.noAudioWarning, true),
    attenuationStrength: clampInt(source.attenuationStrength, 0, 100, DEFAULT_VOICE_SETTINGS.attenuationStrength),
    attenuateWhenISpeak: clampBool(source.attenuateWhenISpeak, false),
    attenuateWhenOthersSpeak: clampBool(source.attenuateWhenOthersSpeak, true),
    sensitivityAuto: clampBool(source.sensitivityAuto, DEFAULT_VOICE_SETTINGS.sensitivityAuto),
    sensitivityThreshold: clampInt(source.sensitivityThreshold, 0, 100, DEFAULT_VOICE_SETTINGS.sensitivityThreshold),
    camResolution: source.camResolution === '720p' || source.camResolution === '1080p' || source.camResolution === '360p'
      ? source.camResolution
      : DEFAULT_VOICE_SETTINGS.camResolution,
    camFps: source.camFps === 15 ? 15 : 30,
    camMirror: clampBool(source.camMirror, true),
    camAdjust: normalizeCamAdjust(source.camAdjust),
    camOriginal: normalizeCamAdjust(source.camOriginal),
  };
}

export function loadVoiceSettings(): VoiceSettings {
  try {
    const raw = localStorage.getItem(VOICE_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_VOICE_SETTINGS };
    return normalizeVoiceSettings(JSON.parse(raw) as Partial<VoiceSettings>);
  } catch {
    return { ...DEFAULT_VOICE_SETTINGS };
  }
}

/** Disparado na janela quando as configurações de voz mudam (volume e dispositivo de saída das lives). */
export const VOICE_SETTINGS_EVENT = 'telinha-voice-settings';

export function saveVoiceSettings(settings: VoiceSettings) {
  const next = normalizeVoiceSettings(settings);
  localStorage.setItem(VOICE_SETTINGS_KEY, JSON.stringify(next));
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new Event(VOICE_SETTINGS_EVENT));
  }
}

/** Volume 0–200% → ganho Web Audio (0–2). */
export function voicePercentToGain(percent: number): number {
  return Math.min(2, Math.max(0, percent / 100));
}

/** 0–100% de atenuação → fator multiplicador 0–1 para lives. */
export function attenuationStrengthToFactor(strengthPercent: number): number {
  const p = Math.min(100, Math.max(0, strengthPercent)) / 100;
  return 1 - p;
}

export function formatPttKeybind(code: string): string {
  if (code === 'Mouse0') return 'MOUSE1';
  if (code === 'Mouse1') return 'MOUSE2';
  if (code === 'Mouse2') return 'MOUSE3';
  if (code === 'Mouse3') return 'MOUSE4';
  if (code === 'Mouse4') return 'MOUSE5';
  if (code.startsWith('Mouse') && /^Mouse\d+$/.test(code)) {
    const idx = Number(code.replace('Mouse', ''));
    return `MOUSE${idx + 1}`;
  }
  if (code === 'Space') return 'ESPAÇO';
  if (code.startsWith('Key')) return code.slice(3).toUpperCase();
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return code.slice(6);
  return code;
}

/**
 * Botão do mouse (`MouseEvent.button`) → código salvo. Esquerdo (0) e direito (2)
 * não são atribuíveis (clique normal e menu de contexto); o do meio (1) mantém o
 * código `Mouse2` já salvo por quem usa; voltar (3) e avançar (4) viram
 * `Mouse3` e `Mouse4`.
 */
export function mouseButtonToPttCode(button: number): string | null {
  if (button === 1) return 'Mouse2';
  if (button === 3) return 'Mouse3';
  if (button === 4) return 'Mouse4';
  return null;
}

export function videoConstraintsForDevice(
  deviceId: string,
  quality: Partial<Pick<VoiceSettings, 'camResolution' | 'camFps'>> = {},
): MediaTrackConstraints {
  const size = CAM_RESOLUTIONS[quality.camResolution ?? DEFAULT_VOICE_SETTINGS.camResolution];
  const fps = quality.camFps ?? DEFAULT_VOICE_SETTINGS.camFps;
  return {
    deviceId: deviceId === 'default' ? undefined : { exact: deviceId },
    width: { ideal: size.width },
    height: { ideal: size.height },
    frameRate: { ideal: fps, max: fps },
  };
}

/**
 * Envio da câmera por par. O teto acompanha a resolução: com 500 kbps fixos, 720p e 1080p chegavam
 * aos outros com 270 a 360 linhas. Quem escolhe 720p ou 1080p mantém a resolução e, na internet
 * fraca, perde quadros; em 360p a fluidez continua na frente.
 */
export function camSendPolicy(resolution: CamResolution): { maxBitrate: number; degradationPreference: 'maintain-resolution' | 'maintain-framerate' } {
  if (resolution === '1080p') return { maxBitrate: 2_500_000, degradationPreference: 'maintain-resolution' };
  if (resolution === '720p') return { maxBitrate: 1_500_000, degradationPreference: 'maintain-resolution' };
  return { maxBitrate: 500_000, degradationPreference: 'maintain-framerate' };
}

/** Troca de câmera: os ajustes são nas unidades da câmera anterior e não servem para a nova. */
export function withCamera(settings: VoiceSettings, videoDeviceId: string): VoiceSettings {
  if (videoDeviceId === settings.videoDeviceId) return settings;
  return { ...settings, videoDeviceId, camAdjust: {}, camOriginal: {} };
}

/** Junta um ajuste e guarda o valor que a câmera tinha antes dele (`current`). */
export function withCamAdjust(settings: VoiceSettings, patch: CamAdjust, current: CamAdjust): VoiceSettings {
  const original: Record<string, unknown> = { ...settings.camOriginal };
  for (const key of Object.keys(patch) as (keyof CamAdjust)[]) {
    if (settings.camAdjust[key] === undefined && original[key] === undefined) original[key] = current[key];
  }
  return { ...settings, camAdjust: { ...settings.camAdjust, ...patch }, camOriginal: normalizeCamAdjust(original) };
}

/** Valores que desfazem os ajustes. Sem o original guardado (versão antiga), usa o neutro da câmera. */
export function restoredCamAdjust(settings: VoiceSettings, caps: CamCapabilities): CamAdjust {
  const middle = (range?: CamRange) => (range ? Math.round((range.min + range.max) / 2) : undefined);
  const neutral: CamAdjust = { brightness: middle(caps.brightness), contrast: middle(caps.contrast), zoom: caps.zoom?.min, autoFocus: true };
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(settings.camAdjust) as (keyof CamAdjust)[]) out[key] = settings.camOriginal[key] ?? neutral[key];
  return normalizeCamAdjust(out);
}

/** Faixa suportada pela câmera para um controle numérico (getCapabilities). */
export interface CamRange { min: number; max: number; step: number }

export interface CamCapabilities {
  brightness?: CamRange;
  contrast?: CamRange;
  zoom?: CamRange;
  /** A câmera permite escolher entre foco contínuo e manual. */
  focus?: boolean;
}

function readRange(value: unknown): CamRange | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { min, max, step } = value as { min?: unknown; max?: unknown; step?: unknown };
  if (typeof min !== 'number' || typeof max !== 'number' || !(max > min)) return undefined;
  return { min, max, step: typeof step === 'number' && step > 0 ? step : (max - min) / 100 };
}

/** Lê só o que a câmera realmente suporta; o resto não aparece na interface. */
export function readCamCapabilities(track: MediaStreamTrack | null | undefined): CamCapabilities {
  if (!track || typeof track.getCapabilities !== 'function') return {};
  try {
    const caps = track.getCapabilities() as Record<string, unknown>;
    const modes = Array.isArray(caps.focusMode) ? (caps.focusMode as unknown[]) : [];
    return {
      brightness: readRange(caps.brightness),
      contrast: readRange(caps.contrast),
      zoom: readRange(caps.zoom),
      focus: modes.includes('continuous') && modes.includes('manual'),
    };
  } catch {
    return {};
  }
}

/** Aplica os ajustes salvos que a câmera suporta. Falha em um controle não derruba os outros. */
export async function applyCamAdjust(track: MediaStreamTrack | null | undefined, adjust: CamAdjust): Promise<void> {
  if (!track || typeof track.applyConstraints !== 'function') return;
  const caps = readCamCapabilities(track);
  const clamp = (v: number, r: CamRange) => Math.min(r.max, Math.max(r.min, v));
  const wanted: Array<Record<string, unknown>> = [];
  if (adjust.brightness !== undefined && caps.brightness) wanted.push({ brightness: clamp(adjust.brightness, caps.brightness) });
  if (adjust.contrast !== undefined && caps.contrast) wanted.push({ contrast: clamp(adjust.contrast, caps.contrast) });
  if (adjust.zoom !== undefined && caps.zoom) wanted.push({ zoom: clamp(adjust.zoom, caps.zoom) });
  if (adjust.autoFocus !== undefined && caps.focus) wanted.push({ focusMode: adjust.autoFocus ? 'continuous' : 'manual' });
  for (const constraint of wanted) {
    try {
      await track.applyConstraints({ advanced: [constraint as MediaTrackConstraintSet] });
    } catch {
      // controle recusado pela câmera: segue com o resto
    }
  }
}

export function mediaConstraintsForProfile(
  settings: VoiceSettings,
  deviceId: string,
): MediaTrackConstraints {
  const base: MediaTrackConstraints = {
    deviceId: deviceId === 'default' ? undefined : { exact: deviceId },
  };
  if (settings.inputProfile === 'studio') {
    return {
      ...base,
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    };
  }
  if (settings.inputProfile === 'custom') {
    return {
      ...base,
      echoCancellation: settings.customEchoCancellation,
      noiseSuppression: settings.customNoiseSuppression,
      autoGainControl: settings.customAutoGainControl,
    };
  }
  // Isolamento de voz (padrão): com ganho automático, como Discord/Meet. Sem ele a maioria dos
  // microfones entrega a fala bem abaixo de -45 dB: chega baixa para os outros e o gate de
  // sensibilidade (limiar mínimo de -49 dB) corta tudo que não é grito.
  return {
    ...base,
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  };
}