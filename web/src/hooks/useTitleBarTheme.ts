import { useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { isTauriDesktop } from '../lib/utils';
import { THEME_APPLIED_EVENT, titleBarColors } from '../lib/theme';

/** Pinta a barra de título nativa do Windows com o tema atual. */
export function useTitleBarTheme(nativeTitlebar: boolean): void {
  useEffect(() => {
    if (!nativeTitlebar || !isTauriDesktop()) return;
    const apply = () => {
      const id = document.documentElement.dataset.theme ?? 'dark';
      // Erro ignorado: no Windows 10 as cores simplesmente não se aplicam.
      void invoke('set_title_bar_theme', titleBarColors(id)).catch(() => {});
    };
    apply();
    window.addEventListener(THEME_APPLIED_EVENT, apply);
    return () => window.removeEventListener(THEME_APPLIED_EVENT, apply);
  }, [nativeTitlebar]);
}
