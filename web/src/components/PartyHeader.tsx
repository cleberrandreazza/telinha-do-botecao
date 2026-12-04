import type { ReactNode } from 'react';
import IconButton from './ui/IconButton';

interface PartyHeaderProps {
  /** Onde o voltar leva, para o leitor de tela e a dica. */
  backTo: string;
  onBack: () => void;
  /** Telas acima desta, da mais alta para a mais próxima. */
  trail?: string[];
  title: string;
  children?: ReactNode;
}

/** Cabeçalho das telas da watch party: voltar redondo, trilha discreta e o título da tela. */
export default function PartyHeader({ backTo, onBack, trail = [], title, children }: PartyHeaderProps) {
  return (
    <header className="flex min-h-11 items-center gap-3">
      <IconButton icon="arrow_back" label={`Voltar para ${backTo}`} variant="surface" size="lg" onClick={onBack} />
      <div className="min-w-0 flex-1">
        {trail.length > 0 && (
          <nav aria-label="Caminho" className="truncate text-caption text-subtle">
            {trail.join(' / ')}
          </nav>
        )}
        <h1 className="truncate text-title-lg font-semibold text-on-surface">{title}</h1>
      </div>
      {children}
    </header>
  );
}
