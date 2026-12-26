/** Modo da Home do site: 'app' mostra o download; 'web' mostra o cartão de criar e entrar. */
export type HomeEntry = 'app' | 'web';

/** Escolha "usar no navegador", lembrada neste aparelho. */
export const HOME_ENTRY_STORAGE_KEY = 'telinha-home-entry';

export interface InitialHomeEntryInput {
  /** Este aparelho pode rodar o app para Windows (PC com Windows). */
  canRunDesktopApp: boolean;
  /** A pessoa chegou com um convite (código ou link). */
  hasInvite: boolean;
  /** A pessoa já escolheu o navegador antes. */
  remembered: boolean;
}

/** Começa pelo app só se ele roda aqui, sem convite e sem escolha anterior do navegador. */
export function initialHomeEntry({ canRunDesktopApp, hasInvite, remembered }: InitialHomeEntryInput): HomeEntry {
  if (!canRunDesktopApp || hasInvite || remembered) return 'web';
  return 'app';
}

/** Lê a escolha guardada. Storage ausente ou com erro conta como "sem escolha". */
export function readRememberedWebEntry(storage: Pick<Storage, 'getItem'> | null): boolean {
  try {
    return storage?.getItem(HOME_ENTRY_STORAGE_KEY) === 'web';
  } catch {
    return false;
  }
}

/** Guarda "usar no navegador". Falha de storage não derruba a tela. */
export function rememberWebEntry(storage: Pick<Storage, 'setItem'> | null): void {
  try {
    storage?.setItem(HOME_ENTRY_STORAGE_KEY, 'web');
  } catch {
    // Sem storage a escolha vale só nesta visita.
  }
}

/** "Voltar para o app" apaga a escolha guardada. */
export function forgetWebEntry(storage: Pick<Storage, 'removeItem'> | null): void {
  try {
    storage?.removeItem(HOME_ENTRY_STORAGE_KEY);
  } catch {
    // Sem storage não há o que apagar.
  }
}

/** localStorage do navegador, ou null se o acesso falhar (modo privado, bloqueio). */
export function browserHomeStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}
