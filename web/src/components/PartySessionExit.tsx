import { useState, type ReactNode } from 'react';
import Button from './ui/Button';

/** Sair: vale para qualquer pessoa e só tira você da sessão. Fica na barra de controles. */
export function LeaveSessionButton({ onLeave }: { onLeave: () => void }) {
  return (
    <Button variant="secondary" size="sm" icon="logout" onClick={onLeave} className="!border-white/25 !bg-white/10 !text-white hover:!bg-white/20">
      Sair da sessão
    </Button>
  );
}

/**
 * Encerrar: só quem criou a sessão vê. Fica no canto de cima, longe do Sair,
 * e pede confirmação porque derruba a sessão de todo mundo.
 */
/** Canto superior direito do player: Convidar e, para quem criou, Encerrar para todos. */
export function SessionTopActions({ children }: { children: ReactNode }) {
  return <div className="pointer-events-auto absolute right-4 top-4 z-40 flex items-start gap-2">{children}</div>;
}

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
        <div role="alertdialog" aria-label="Encerrar a sessão" className="absolute right-0 top-full mt-2 w-72 animate-pop-in rounded-2xl border border-line bg-surface p-4 shadow-modal">
          <p className="text-body font-semibold text-on-surface">Encerrar a sessão para todos?</p>
          <p className="mt-1 text-label text-on-surface-variant">O vídeo para e todo mundo volta para o palco. Para sair só você, use “Sair da sessão”.</p>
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
