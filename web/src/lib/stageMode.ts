/** Modos do palco da sala. Cada pessoa escolhe o seu; novos modos entram nesta lista. */
export type StageMode = 'lives' | 'party';

export const STAGE_MODES: ReadonlyArray<{ id: StageMode; label: string; icon: string }> = [
  { id: 'lives', label: 'Lives', icon: 'screen_share' },
  { id: 'party', label: 'Watch party', icon: 'theaters' },
];

export const STAGE_MODE_KEY = 'botecao-stage-mode';
export const DEFAULT_STAGE_MODE: StageMode = 'lives';

export function normalizeStageMode(raw: unknown): StageMode {
  return STAGE_MODES.some((mode) => mode.id === raw) ? (raw as StageMode) : DEFAULT_STAGE_MODE;
}

export function loadStageMode(storage: Pick<Storage, 'getItem'> | null = safeStorage()): StageMode {
  try {
    return normalizeStageMode(storage?.getItem(STAGE_MODE_KEY));
  } catch {
    return DEFAULT_STAGE_MODE;
  }
}

export function saveStageMode(mode: StageMode, storage: Pick<Storage, 'setItem'> | null = safeStorage()) {
  try {
    storage?.setItem(STAGE_MODE_KEY, normalizeStageMode(mode));
  } catch {
    // sem armazenamento: o modo vale só nesta sessão
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
