import type { ReactNode } from 'react';
import IconButton from './ui/IconButton';
import { isTauriDesktop } from '../lib/utils';
import { AppTitlebar } from './ui/AppWindowControls';

interface PartyHeaderProps {
  /** Renderiza dentro da Room, que já fornece a barra da janela. */
  embeddedInRoom?: boolean;
  /** Onde o voltar leva, para o leitor de tela e a dica. */
  backTo: string;
  onBack: () => void;
  /** Telas acima desta, da mais alta para a mais próxima. */
  trail?: string[];
  title: string;
  children?: ReactNode;
  onClose?: () => void;
  showControls?: boolean;
}

/**
 * Cabeçalho das telas da watch party: voltar redondo, trilha discreta e o título da tela.
 * Fica grudado no topo do scroll. O pai usa px-6 (md:px-10); a margem negativa puxa a faixa
 * até a borda para o conteúdo não passar pelos lados.
 */
export default function PartyHeader({ embeddedInRoom = false, backTo, onBack, trail = [], title, children, onClose, showControls = true }: PartyHeaderProps) {
  const className = 'sticky top-0 z-20 -mx-6 flex min-h-11 shrink-0 items-center gap-3 bg-background/95 px-6 pt-8 pb-[20px] backdrop-blur md:-mx-10 md:px-10';
  const content = (
    <>
      <IconButton icon="arrow_back" label={`Voltar para ${backTo}`} showTitle={false} variant="surface" size="lg" onClick={onBack} />
      <div className="pointer-events-none min-w-0 flex-1 select-none">
        {trail.length > 0 && (
          <nav aria-label="Caminho" className="truncate text-caption text-subtle">
            {trail.join(' / ')}
          </nav>
        )}
        <h1 className="truncate text-title-lg font-semibold text-on-surface">{title}</h1>
      </div>
      {children && <div className="ml-auto flex shrink-0 items-center gap-2">{children}</div>}
    </>
  );
  if (isTauriDesktop() && !embeddedInRoom) return <AppTitlebar onClose={onClose} showControls={showControls} className={className}>{content}</AppTitlebar>;
  return <header className={className}>{content}</header>;
}
