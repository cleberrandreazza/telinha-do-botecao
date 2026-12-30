import type { ReactNode } from 'react';

interface DockShellProps {
  /** Colado no rodapé da barra lateral expandida (largura 240, sem cantos). */
  attached?: boolean;
  /** Distância da borda esquerda da janela quando flutua (px). */
  leftOffset?: number;
  /** Linhas do cartão, de cima para baixo. */
  status: ReactNode;
  statusAction: ReactNode;
  rows: ReactNode[];
}

/**
 * Menu de controles da sala, sempre aberto como na versão antiga.
 * Flutua no canto inferior esquerdo (ao lado do trilho da sala) ou, com a barra
 * lateral expandida, fica colado no rodapé dela ocupando a largura da coluna.
 */
export default function DockShell({
  attached = false,
  leftOffset = 12,
  status,
  statusAction,
  rows,
}: DockShellProps) {
  return (
    <div
      className={`absolute z-40 ${attached ? 'bottom-0 left-0 w-60' : ''}`}
      style={attached ? undefined : { left: leftOffset, bottom: 'calc(0.75rem + env(safe-area-inset-bottom, 0px))' }}
      role="region"
      aria-label="Controles da sala"
    >
      <div className={attached
        ? 'w-full border-t border-r border-line bg-surface-container-low'
        : 'w-[232px] [@media(pointer:coarse)]:w-[280px] rounded-2xl border border-line bg-surface shadow-float'}>
        <div className="flex items-center gap-2 pl-3 pr-2 pt-2">
          <div className="min-w-0 flex-1">{status}</div>
          {statusAction}
        </div>
        {rows.map((row, index) => <div key={index}>{row}</div>)}
      </div>
    </div>
  );
}
