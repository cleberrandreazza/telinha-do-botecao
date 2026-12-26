const STABLE_VOLUME_PREF_KEY = 'botecao-party-stable-volume';

/** Chave "Volume estável": desligada por padrão; só `on` liga. */
export function loadStableVolumePref(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(STABLE_VOLUME_PREF_KEY) === 'on';
  } catch {
    return false;
  }
}

export function saveStableVolumePref(on: boolean): void {
  try {
    localStorage.setItem(STABLE_VOLUME_PREF_KEY, on ? 'on' : 'off');
  } catch { /* sem armazenamento: vale só nesta sessão */ }
}
