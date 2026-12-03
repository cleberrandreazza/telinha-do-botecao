export type VoiceInputProfile = 'isolation' | 'studio' | 'custom';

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
}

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
  pttKeybind: 'KeyV',
  pttReleaseDelayMs: 120,
  noAudioWarning: true,
  attenuationStrength: 0,
  attenuateWhenISpeak: false,
  attenuateWhenOthersSpeak: true,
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

export function saveVoiceSettings(settings: VoiceSettings) {
  const next = normalizeVoiceSettings(settings);
  localStorage.setItem(VOICE_SETTINGS_KEY, JSON.stringify(next));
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

export function videoConstraintsForDevice(deviceId: string): MediaTrackConstraints {
  return {
    deviceId: deviceId === 'default' ? undefined : { exact: deviceId },
    width: { ideal: 640 },
    height: { ideal: 360 },
    frameRate: { ideal: 24, max: 24 },
  };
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
  return {
    ...base,
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: false,
  };
}