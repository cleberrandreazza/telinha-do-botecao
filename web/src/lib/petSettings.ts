export type PetSkin = 'none' | 'retro' | 'slot2' | 'slot3' | 'slot4' | 'custom';
export type PetBehavior = 'free' | 'discord' | 'desktop';
export type PetMood = 'idle' | 'alert' | 'active' | 'sleep' | 'away' | 'sad';

export interface PetSettings {
  visible: boolean;
  skin: PetSkin;
  behavior: PetBehavior;
  customSprite?: string | null;
  customSprites?: Partial<Record<PetMood, string>>;
  targetWindowTitle?: string | null;
}

const KEY = 'telinha-pet-settings';
export const DEFAULT_PET_SETTINGS: PetSettings = {
  visible: true,
  skin: 'retro',
  behavior: 'free',
  customSprite: null,
  targetWindowTitle: null,
};

export function loadPetSettings(defaultBehavior: PetBehavior = DEFAULT_PET_SETTINGS.behavior): PetSettings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULT_PET_SETTINGS, behavior: defaultBehavior };
    const value = JSON.parse(raw) as Partial<PetSettings>;
    const customSprites: Partial<Record<PetMood, string>> = {};
    for (const mood of ['idle', 'alert', 'active', 'sleep', 'away', 'sad'] as const) {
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
      targetWindowTitle: typeof value.targetWindowTitle === 'string' ? value.targetWindowTitle : null,
    };
  } catch { return { ...DEFAULT_PET_SETTINGS, behavior: defaultBehavior }; }
}

export function savePetSettings(value: PetSettings): void {
  try { localStorage.setItem(KEY, JSON.stringify(value)); } catch { /* storage pode estar indisponível */ }
}
