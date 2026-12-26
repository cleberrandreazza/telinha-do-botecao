import { useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { isTauriDesktop } from '../lib/utils';
import { THEME_APPLIED_EVENT, windowBorderColor } from '../lib/theme';

/** Pinta o contorno da janela principal do Windows com a cor de fundo do tema. */
export function useWindowBorderTheme(): void {
  useEffect(() => {
    if (!isTauriDesktop()) return;
    const apply = () => {
      const id = document.documentElement.dataset.theme ?? 'dark';
      // Erro ignorado: no Windows 10 o atributo simplesmente não se aplica.
      void invoke('set_window_border_color', { background: windowBorderColor(id) }).catch(() => {});
    };
    apply();
    window.addEventListener(THEME_APPLIED_EVENT, apply);
    return () => window.removeEventListener(THEME_APPLIED_EVENT, apply);
  }, []);
}
