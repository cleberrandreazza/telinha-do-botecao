import { useRef, type MouseEvent, type ReactNode } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { WindowControls } from 'tauri-controls';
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
  const controlsRef = useRef<HTMLDivElement>(null);
  if (!isTauriDesktop()) return null;

  const toneClasses = tone === 'overlay'
    ? '[&>button]:text-white [&>button:not(:last-child):hover]:bg-white/15 [&>button:last-child:hover]:bg-[#c42b1c] [&>button:last-child:hover]:text-white'
    : '[&>button]:text-on-surface [&>button:not(:last-child):hover]:bg-overlay/10 [&>button:last-child:hover]:bg-[#c42b1c] [&>button:last-child:hover]:text-white';
  const visibilityClasses = [
    showMinimize ? '' : '[&>button:first-child]:hidden',
    showMaximize ? '' : '[&>button:nth-child(2)]:hidden',
  ].filter(Boolean).join(' ');

  const handleClickCapture = (event: MouseEvent<HTMLDivElement>) => {
    if (!onClose) return;
    const button = (event.target as HTMLElement).closest('button');
    const controls = controlsRef.current?.firstElementChild;
    if (!button || button.parentElement !== controls || button !== controls?.lastElementChild) return;
    event.preventDefault();
    event.stopPropagation();
    onClose();
  };

  return (
    <div ref={controlsRef} onClickCapture={handleClickCapture}>
      <WindowControls
        platform="windows"
        className={`${toneClasses} ${visibilityClasses}`}
      />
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
          void getCurrentWebviewWindow().startDragging();
        }
      } : undefined}
      className={`flex min-w-0 w-full items-center ${className}`}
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
