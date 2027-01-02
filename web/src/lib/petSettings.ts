import { petAppFromTitle } from './petApps.ts';
import { isLinuxDesktop } from './utils.ts';

export type PetSkin = 'none' | 'retro' | 'slot2' | 'slot3' | 'slot4' | 'custom';
export type PetBehavior = 'free' | 'discord' | 'desktop';
export type PetMood = 'idle' | 'alert' | 'active' | 'away' | 'sad' | 'surprise';
export type PetCorner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

export interface PetSettings {
  visible: boolean;
  skin: PetSkin;
  behavior: PetBehavior;
  customSprite?: string | null;
  customSprites?: Partial<Record<PetMood, string>>;
  /** Executável do app acompanhado, em minúsculas. Vazio = Discord. */
  targetApp?: string | null;
  scale: number;
  position: PetCorner;
}

const KEY = 'telinha-pet-settings';
export const DEFAULT_PET_SETTINGS: PetSettings = {
  visible: true,
  skin: 'retro',
  behavior: 'free',
  customSprite: null,
  targetApp: null,
  scale: 1,
  position: 'bottom-right',
};

export function loadPetSettings(defaultBehavior: PetBehavior = DEFAULT_PET_SETTINGS.behavior): PetSettings {
  const settings = readPetSettings(defaultBehavior);
  // Ainda não há Pet no Linux. Visível, ele calaria os sons e avisos da janela principal.
  return isLinuxDesktop() ? { ...settings, visible: false } : settings;
}

function readPetSettings(defaultBehavior: PetBehavior): PetSettings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULT_PET_SETTINGS, behavior: defaultBehavior };
    const value = JSON.parse(raw) as Partial<PetSettings> & { targetWindowTitle?: unknown };
    const customSprites: Partial<Record<PetMood, string>> = {};
    for (const mood of ['idle', 'alert', 'active', 'surprise', 'away', 'sad'] as const) {
      const sprite = value.customSprites?.[mood];
      if (typeof sprite === 'string') customSprites[mood] = sprite;
    }
    return {
      visible: value.visible !== false,
      skin: value.skin === 'custom' || (value.skin === 'retro' && typeof value.customSprite === 'string')
        ? 'custom'
        : value.skin === 'none' || value.skin === 'slot2' || value.skin === 'slot3' || value.skin === 'slot4'
          ? value.skin
          : 'retro',
      behavior: value.behavior === 'discord' || value.behavior === 'desktop' ? value.behavior : 'free',
      customSprite: typeof value.customSprite === 'string' ? value.customSprite : null,
      customSprites,
      targetApp: typeof value.targetApp === 'string' ? value.targetApp : petAppFromTitle(value.targetWindowTitle),
      scale: typeof value.scale === 'number' && Number.isFinite(value.scale) ? Math.min(1.5, Math.max(0.7, value.scale)) : 1,
      position: value.position === 'top-left' || value.position === 'top-right' || value.position === 'bottom-left' ? value.position : 'bottom-right',
    };
  } catch { return { ...DEFAULT_PET_SETTINGS, behavior: defaultBehavior }; }
}

export function savePetSettings(value: PetSettings): void {
  try { localStorage.setItem(KEY, JSON.stringify(value)); } catch { /* storage pode estar indisponível */ }
}
