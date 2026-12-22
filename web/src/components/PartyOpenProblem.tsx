import { useEffect, useState } from 'react';
import { m } from 'motion/react';
import { friendlyCopy } from '../lib/friendlyMessage';
import Button from './ui/Button';
import Icon from './ui/Icon';

interface PartyOpenProblemProps {
  title: string;
  background?: string;
  logo?: string;
  /** Texto interno da falha; a tela só mostra a versão traduzida. */
  message: string;
  /** O app ainda está tentando sozinho. */
  recovering?: boolean;
  onRetry?: () => void;
  /** Só para quem pode trocar o vídeo da sala. */
  onOpenSources?: () => void;
  /** Última saída no player nativo. */
  onFallback?: () => void;
}

/**
 * O vídeo não abriu: mesma cena do carregamento (fundo e logo do filme), sem cartão de erro.
 * Enquanto o app tenta de novo sozinho, só avisa que está demorando.
 */
export default function PartyOpenProblem({
  title,
  background,
  logo,
  message,
  recovering = false,
  onRetry,
  onOpenSources,
  onFallback,
}: PartyOpenProblemProps) {
  const copy = friendlyCopy(message);
  const heading = recovering ? 'Está demorando mais que o normal' : copy.rewritten ? copy.title : 'Este vídeo não abriu agora';
  const body = recovering
    ? 'Continuamos tentando. O vídeo começa sozinho assim que responder.'
    : copy.rewritten ? copy.body : 'Tente de novo em instantes ou escolha outra fonte.';

  return (
    <div className="party-center absolute inset-0 flex items-center justify-center overflow-hidden bg-black px-8 text-center text-white">
      {background && (
        <img src={background} alt="" referrerPolicy="no-referrer" className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-40" />
      )}
      <m.div
        role="status"
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.28, ease: [0.2, 0.8, 0.2, 1] }}
        className="relative flex max-w-xl flex-col items-center"
      >
        {logo
          ? <img src={logo} alt={title} referrerPolicy="no-referrer" className="max-h-32 max-w-sm object-contain" />
          : <p className="line-clamp-3 break-words text-title-lg font-bold">{title}</p>}
        <p className="mt-8 flex items-center gap-2 text-callout font-semibold">
          {recovering && <Icon name="progress_activity" size={18} className="shrink-0 animate-spin" />}
          {heading}
        </p>
        <p className="mt-1 max-w-md text-body text-white/70">{body}</p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          {onOpenSources && (
            <Button variant={recovering ? 'secondary' : 'primary'} onClick={onOpenSources}>Escolher outra fonte</Button>
          )}
          {!recovering && onRetry && (
            <Button variant={onOpenSources ? 'secondary' : 'primary'} onClick={onRetry}>Tentar de novo</Button>
          )}
          {!recovering && onFallback && (
            <Button variant="ghost" className="!text-white hover:!bg-white/10" onClick={onFallback}>Abrir no player simples</Button>
          )}
        </div>
      </m.div>
    </div>
  );
}

/** Carregamento longo: oferece outra fonte sem interromper a abertura. */
export function SlowOpening({ afterMs, onOpenSources }: { afterMs: number; onOpenSources: () => void }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), afterMs);
    return () => window.clearTimeout(timer);
  }, [afterMs]);
  if (!visible) return null;
  return (
    <m.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.28, ease: [0.2, 0.8, 0.2, 1] }}
      className="absolute inset-x-0 bottom-20 z-20 flex flex-wrap items-center justify-center gap-3 px-6 text-white"
    >
      <p role="status" className="text-body text-white/70">Está demorando mais que o normal.</p>
      <Button variant="secondary" size="sm" onClick={onOpenSources}>Escolher outra fonte</Button>
    </m.div>
  );
}
