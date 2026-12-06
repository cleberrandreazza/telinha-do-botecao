import { useEffect, useState } from 'react';
import Icon from './ui/Icon';

/** Capa ou prévia que não chega: para de girar e deixa o cartão quieto. */
export const THUMB_GIVE_UP_MS = 12_000;

export type ThumbPhase = 'loading' | 'ready' | 'failed';

/**
 * Enquanto `src` não pintou, fica em `loading`.
 * Uma troca de quadro que já estava na tela não volta a girar.
 * Sem imagem (ou com a carga pendurada), desiste em `giveUpMs`.
 */
export function useThumbPhase(src: string | undefined, giveUpMs = THUMB_GIVE_UP_MS): {
  phase: ThumbPhase;
  onLoad: () => void;
  onError: () => void;
} {
  const token = src ?? '';
  const [phase, setPhase] = useState<ThumbPhase>('loading');
  const [tracked, setTracked] = useState(token);
  if (tracked !== token) {
    setTracked(token);
    setPhase((current) => (!token || current !== 'ready' ? 'loading' : 'ready'));
  }

  useEffect(() => {
    if (phase !== 'loading') return;
    const timer = window.setTimeout(() => {
      setPhase((current) => (current === 'loading' ? 'failed' : current));
    }, giveUpMs);
    return () => window.clearTimeout(timer);
  }, [phase, token, giveUpMs]);

  return {
    phase,
    onLoad: () => setPhase('ready'),
    onError: () => setPhase('failed'),
  };
}

/** Cache e data URL às vezes já estão prontos quando o `ref` corre, sem `onLoad`. */
export function noteDecodedThumb(node: HTMLImageElement | null, onLoad: () => void) {
  if (node?.complete && node.naturalWidth > 0) onLoad();
}

/** Giro no centro do cartão. O pai é `relative` e já tem o tamanho final. */
export default function ThumbLoader({
  label = 'Carregando imagem',
  className = '',
}: {
  label?: string;
  className?: string;
}) {
  return (
    <span
      role="status"
      aria-label={label}
      className={`pointer-events-none absolute inset-0 grid place-items-center ${className}`}
    >
      <Icon name="progress_activity" size={28} className="animate-spin text-primary" />
    </span>
  );
}
