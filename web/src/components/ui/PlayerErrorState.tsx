import { m } from 'motion/react';
import { friendlyCopy } from '../../lib/friendlyMessage';
import Button from './Button';
import Icon from './Icon';

const EASE = [0.2, 0, 0, 1] as const;

interface PlayerErrorStateProps {
  /** Texto vindo do player. Frases técnicas são traduzidas antes de aparecer. */
  message: string;
  title?: string;
  /** `movie` para falha de vídeo, `error` para falha de conexão. */
  icon?: 'movie' | 'error';
  actionLabel?: string;
  onAction?: () => void;
  secondaryActionLabel?: string;
  onSecondaryAction?: () => void;
  /** Grade de 2–4 lives: o cartão fica menor para caber no quadrante. */
  compact?: boolean;
  /** `inline` ocupa o fluxo do painel. O padrão flutua no centro do vídeo. */
  placement?: 'overlay' | 'inline';
  className?: string;
}

/** Erro no centro do vídeo: título curto, explicação e uma ação opcional. */
export function PlayerErrorState({
  message,
  title,
  icon = 'movie',
  actionLabel,
  onAction,
  secondaryActionLabel,
  onSecondaryAction,
  compact = false,
  placement = 'overlay',
  className = '',
}: PlayerErrorStateProps) {
  const copy = friendlyCopy(message);
  const heading = title ?? (copy.rewritten ? copy.title : 'Não foi possível reproduzir este vídeo');
  const detail = copy.body === heading ? 'Tente de novo ou escolha outra fonte.' : copy.body;

  return (
    <div
      className={
        placement === 'overlay'
          ? `pointer-events-none absolute inset-0 z-20 flex items-center justify-center p-4 ${className}`
          : `flex items-center justify-center p-4 ${className}`
      }
    >
      <m.div
        role="alert"
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.2, ease: EASE }}
        className={`pointer-events-auto w-full max-w-sm rounded-xl border border-rose-400/40 bg-[#111318] text-center text-white shadow-modal ${compact ? 'p-3' : 'p-4'}`}
      >
        <Icon name={icon} size={compact ? 18 : 22} className="mx-auto text-rose-300" />
        <p className={`mt-2 font-semibold ${compact ? 'text-label' : 'text-body'}`}>{heading}</p>
        <p className={`mt-1 leading-snug text-white/80 ${compact ? 'text-caption' : 'text-label'}`}>{detail}</p>
        {(onAction && actionLabel) || (onSecondaryAction && secondaryActionLabel) ? (
          <div className="mt-3 flex flex-wrap justify-center gap-2">
            {onAction && actionLabel && (
              <Button variant="secondary" size="sm" onClick={onAction}>
                {actionLabel}
              </Button>
            )}
            {onSecondaryAction && secondaryActionLabel && (
              <Button variant="ghost" size="sm" onClick={onSecondaryAction}>
                {secondaryActionLabel}
              </Button>
            )}
          </div>
        ) : null}
      </m.div>
    </div>
  );
}
