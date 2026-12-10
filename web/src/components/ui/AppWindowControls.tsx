import { useEffect, useState, type ReactNode } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { isTauriDesktop } from '../../lib/utils';

export interface AppWindowControlsProps {
  onClose?: () => void;
  tone?: 'theme' | 'overlay';
  showMinimize?: boolean;
  showMaximize?: boolean;
}

export function AppWindowControls({
  onClose,
  tone = 'theme',
  showMinimize = true,
  showMaximize = true,
}: AppWindowControlsProps) {
  const desktop = isTauriDesktop();
  // O botão mostra o estado real: maximizado vira "Restaurar", com o ícone de
  // duas janelas sobrepostas em vez do quadrado único.
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    if (!desktop) return;
    const win = getCurrentWebviewWindow();
    let disposed = false;
    let stop: (() => void) | undefined;
    const sync = () => {
      void win.isMaximized()
        .then((value) => { if (!disposed) setMaximized(value); })
        .catch(() => {});
    };
    sync();
    void win.onResized(sync).then((unlisten) => {
      if (disposed) unlisten();
      else stop = unlisten;
    }).catch(() => {});
    return () => {
      disposed = true;
      stop?.();
    };
  }, [desktop]);
  if (!desktop) return null;

  const win = getCurrentWebviewWindow();
  const handleToggleMaximize = () => {
    void win.toggleMaximize()
      .then(() => win.isMaximized())
      .then(setMaximized)
      .catch(() => {});
  };
  const handleClose = () => {
    if (onClose) {
      onClose();
      return;
    }
    if (win.label === 'main') {
      void invoke('hide_main_window').catch(() => {});
      return;
    }
    void win.close().catch(() => {});
  };

  const buttonBase =
    tone === 'overlay'
      ? 'grid h-8 w-[46px] place-items-center text-white transition-colors hover:bg-white/15'
      : 'grid h-8 w-[46px] place-items-center text-on-surface transition-colors hover:bg-overlay/10';

  const closeBase =
    tone === 'overlay'
      ? 'grid h-8 w-[46px] place-items-center text-white transition-colors hover:bg-[#c42b1c] hover:text-white'
      : 'grid h-8 w-[46px] place-items-center text-on-surface transition-colors hover:bg-[#c42b1c] hover:text-white';

  return (
    <div data-no-drag className="flex shrink-0 items-center">
      {showMinimize && (
        <button
          type="button"
          aria-label="Minimizar"
          onClick={() => void win.minimize().catch(() => {})}
          className={buttonBase}
        >
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
            <path d="M0 5H10" stroke="currentColor" strokeWidth="1" />
          </svg>
        </button>
      )}
      {showMaximize && (
        <button
          type="button"
          aria-label={maximized ? 'Restaurar' : 'Maximizar'}
          title={maximized ? 'Restaurar' : 'Maximizar'}
          onClick={handleToggleMaximize}
          className={buttonBase}
        >
          {maximized ? (
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
              <path d="M2.5 2.5V0.5H9.5V7.5H7.5" stroke="currentColor" strokeWidth="1" />
              <rect x="0.5" y="2.5" width="7" height="7" stroke="currentColor" strokeWidth="1" />
            </svg>
          ) : (
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
              <rect x="0.5" y="0.5" width="9" height="9" stroke="currentColor" strokeWidth="1" />
            </svg>
          )}
        </button>
      )}
      <button
        type="button"
        aria-label="Fechar"
        onClick={handleClose}
        className={closeBase}
      >
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
          <path d="M0.5 0.5L9.5 9.5M9.5 0.5L0.5 9.5" stroke="currentColor" strokeWidth="1.1" />
        </svg>
      </button>
    </div>
  );
}

export interface AppTitlebarProps extends AppWindowControlsProps {
  children?: ReactNode;
  className?: string;
  showControls?: boolean;
}

export function AppTitlebar({ children, className = '', showControls = true, ...controlsProps }: AppTitlebarProps) {
  const desktop = isTauriDesktop();
  return (
    <div
      data-tauri-drag-region={desktop ? true : undefined}
      onMouseDown={desktop ? (event) => {
        if (event.button === 0 && !(event.target as HTMLElement).closest('button, input, select, a, [data-no-drag]')) {
          void getCurrentWebviewWindow().startDragging().catch(() => {});
        }
      } : undefined}
      className={`flex min-w-0 w-full items-center select-none ${className}`}
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">{children}</div>
      {desktop && showControls && (
        <div className="ml-auto shrink-0">
          <AppWindowControls {...controlsProps} />
        </div>
      )}
    </div>
  );
}

export default AppWindowControls;
