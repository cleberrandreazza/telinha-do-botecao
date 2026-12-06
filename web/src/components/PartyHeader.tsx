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

/**
 * Cabeçalho das telas da watch party: voltar redondo, trilha discreta e o título da tela.
 * Fica grudado no topo do scroll. O pai usa px-6 (md:px-10); a margem negativa puxa a faixa
 * até a borda para o conteúdo não passar pelos lados.
 */
export default function PartyHeader({ backTo, onBack, trail = [], title, children }: PartyHeaderProps) {
  return (
    <header className="sticky top-0 z-20 -mx-6 flex min-h-11 shrink-0 items-center gap-3 bg-background/95 px-6 pt-8 pb-[20px] backdrop-blur md:-mx-10 md:px-10">
      <IconButton icon="arrow_back" label={`Voltar para ${backTo}`} showTitle={false} variant="surface" size="lg" onClick={onBack} />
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
