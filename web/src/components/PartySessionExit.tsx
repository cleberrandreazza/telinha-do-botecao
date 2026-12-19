import { useState, type ReactNode } from 'react';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import PartyHeader from './PartyHeader';
import Button from './ui/Button';
import { isTauriDesktop } from '../lib/utils';

/**
 * Cabeçalho fixo do player, no mesmo padrão das outras telas.
 * A sessão fica sob a lista, então a trilha é Home / Watch party.
 * Em tela cheia some: o vídeo ocupa a tela e o voltar volta com o Escape.
 */
export function SessionPlayerHeader({
  title,
  onBack,
  canEnd = false,
  onEnd,
  actions,
  hidden = false,
}: {
  title: string;
  onBack: () => void;
  canEnd?: boolean;
  onEnd: () => void;
  actions?: ReactNode;
  /** Em tela cheia o cabeçalho some para não cobrir o vídeo. */
  hidden?: boolean;
}) {
  const label = title.trim();
  if (hidden) return null;
  if (isTauriDesktop()) {
    return (
      <div data-session-player-header="true" className="absolute inset-x-0 top-0 z-40">
        <div
          data-tauri-drag-region
          onMouseDown={(event) => {
            if (event.button === 0 && !(event.target as HTMLElement).closest('button, input, select, a, [data-no-drag]')) {
              void getCurrentWebviewWindow().startDragging();
            }
          }}
          className="flex h-10 w-full items-center gap-1 bg-black/20 px-1"
        >
          <Button variant="ghost" size="sm" icon="arrow_back" onClick={onBack} className="!text-white hover:!bg-white/10">
            Sair da sessão
          </Button>
          <div className="min-w-0 flex-1" />
          {canEnd && <EndSessionControl onEnd={onEnd} />}
          {actions}
        </div>
      </div>
    );
  }
  return (
    <div data-session-player-header className="pointer-events-none absolute inset-x-0 top-0 z-40">
      <div className="pointer-events-auto cursor-auto bg-background px-6 md:px-10">
        <div className="pb-3">
          <PartyHeader backTo="Watch party" onBack={onBack} trail={['Home', 'Watch party']} title={label || 'Watch party'} showControls={false}>
            {(actions || canEnd) && (
              <div className="flex shrink-0 items-center gap-2">
                {canEnd && <EndSessionControl onEnd={onEnd} />}
                {actions}
              </div>
            )}
          </PartyHeader>
        </div>
      </div>
    </div>
  );
}

/**
 * Encerrar: só quem criou a sessão vê. Fica no canto do cabeçalho
 * e pede confirmação porque derruba a sessão de todo mundo.
 */
export function EndSessionControl({ onEnd, onOpenChange }: { onEnd: () => void; onOpenChange?: (open: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const toggle = (next: boolean) => {
    setOpen(next);
    onOpenChange?.(next);
  };
  return (
    <div className="relative">
      <Button variant="danger" size="sm" icon="stop_circle" aria-expanded={open} onClick={() => toggle(!open)}>
        Encerrar para todos
      </Button>
      {open && (
        <div role="alertdialog" aria-label="Encerrar a sessão" className="absolute right-0 top-full z-50 mt-2 w-72 animate-pop-in rounded-2xl border border-line bg-surface p-4 shadow-modal">
          <p className="text-body font-semibold text-on-surface">Encerrar a sessão para todos?</p>
          <p className="mt-1 text-label text-on-surface-variant">O vídeo para e todo mundo sai da sessão. Para sair só você, use a seta de voltar.</p>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => toggle(false)}>Cancelar</Button>
            <Button
              variant="danger"
              size="sm"
              autoFocus
              onClick={() => {
                toggle(false);
                onEnd();
              }}
            >
              Encerrar
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
