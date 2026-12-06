import { m } from 'motion/react';
import { friendlyCopy } from '../../lib/friendlyMessage';
import Icon from './Icon';

const EASE = [0.2, 0, 0, 1] as const;

interface FeedbackBannerProps {
  message: string;
  /** Aviso (âmbar) ou erro (rosa). Sem tom, a frase decide. */
  tone?: 'warning' | 'error';
  id?: string;
  className?: string;
}

/** Aviso ou erro de painel, modal ou campo. Não estica pela tela inteira. */
export function FeedbackBanner({ message, tone, id, className = '' }: FeedbackBannerProps) {
  const copy = friendlyCopy(message);
  const resolved = tone ?? copy.tone;
  const warning = resolved === 'warning';
  const showTitle = copy.rewritten && copy.title !== copy.body;

  return (
    <m.div
      id={id}
      role="alert"
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2, ease: EASE }}
      className={`flex w-full max-w-sm items-start gap-3 rounded-xl border bg-[#111318] p-3 text-left text-white ${warning ? 'border-amber-400/50' : 'border-rose-400/50'} ${className}`}
    >
      <Icon name={warning ? 'warning' : 'error'} size={18} className={warning ? 'mt-0.5 text-amber-300' : 'mt-0.5 text-rose-300'} />
      <div className="min-w-0">
        {showTitle && <p className="text-label font-semibold">{copy.title}</p>}
        <p className={`text-label leading-snug text-white/80 ${showTitle ? 'mt-1' : ''}`}>{copy.body}</p>
      </div>
    </m.div>
  );
}
