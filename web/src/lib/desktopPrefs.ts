/** Preferências do app desktop que moram no Windows (inicialização e bandeja). Veja `desktop_prefs.rs`. */
export interface DesktopPrefs {
  /** Falso no `tauri dev`: a opção aparece desativada. */
  supported: boolean;
  autostart: boolean;
  closeToTray: boolean;
}

export type DesktopPrefsPatch = Partial<Pick<DesktopPrefs, 'autostart' | 'closeToTray'>>;

let cachedPrefs: DesktopPrefs | null = null;

/** Últimas preferências lidas (sem esperar o app), para a tela não abrir com as chaves apagadas. */
export function peekDesktopPrefs(): DesktopPrefs | null {
  return cachedPrefs;
}

export async function readDesktopPrefs(): Promise<DesktopPrefs | null> {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    cachedPrefs = await invoke<DesktopPrefs>('desktop_prefs_get');
    return cachedPrefs;
  } catch {
    return null;
  }
}

/** Grava na hora. Lança com a mensagem do Windows quando recusa. */
export async function writeDesktopPrefs(patch: DesktopPrefsPatch): Promise<DesktopPrefs> {
  const { invoke } = await import('@tauri-apps/api/core');
  try {
    cachedPrefs = await invoke<DesktopPrefs>('desktop_prefs_set', patch);
    return cachedPrefs;
  } catch (cause) {
    throw new Error(typeof cause === 'string' ? cause : 'Não foi possível salvar esta opção.');
  }
}
