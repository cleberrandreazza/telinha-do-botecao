import type { MouseEvent } from 'react';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';

/**
 * Clique na área livre de uma barra: um arrasta a janela, dois maximizam ou restauram.
 * A barra não leva `data-tauri-drag-region`: o script do Tauri reagiria ao mesmo clique e
 * o arrasto desfaria a janela que ele acabou de maximizar.
 */
export function handleWindowDrag(event: MouseEvent<HTMLElement>, canMaximize = true): void {
  if (event.button !== 0 || document.fullscreenElement) return;
  if ((event.target as HTMLElement).closest('button, input, select, a, [data-no-drag]')) return;
  const win = getCurrentWebviewWindow();
  if (event.detail === 1) {
    void win.startDragging().catch(() => {});
  } else if (event.detail === 2 && canMaximize) {
    event.preventDefault();
    void win.toggleMaximize().catch(() => {});
  }
}
