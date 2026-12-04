import type { ReactNode } from 'react';
import Button from './ui/Button';
import Icon from './ui/Icon';

export interface InviteNoticeProps {
  /** Nome do ícone em `ui/Icon`. */
  icon?: string;
  /** Imagem no lugar do ícone (a thumb da sessão, por exemplo). */
  media?: ReactNode;
  title: string;
  message: string;
  actionLabel: string;
  onAction: () => void;
  onDismiss: () => void;
  /** Tempo para aceitar. Some sozinho no fim; o mouse por cima pausa. */
  timeoutMs?: number;
}

/** Convite flutuante com uma ação. O texto e o ícone vêm de quem usa. */
export default function InviteNotice({
  icon = 'info',
  media,
  title,
  message,
  actionLabel,
  onAction,
  onDismiss,
  timeoutMs,
}: InviteNoticeProps) {
  return (
    <div
      role="status"
      className="group pointer-events-auto relative flex w-full animate-slide-in-right items-start gap-3 overflow-hidden rounded-2xl border border-line bg-surface/95 p-3 shadow-modal backdrop-blur-xl"
    >
      {timeoutMs ? (
        <span
          aria-hidden
          onAnimationEnd={onDismiss}
          style={{ animation: `invite-drain ${timeoutMs}ms linear forwards` }}
          className="invite-timer absolute inset-x-0 bottom-0 h-1 origin-left bg-primary group-hover:[animation-play-state:paused] group-focus-within:[animation-play-state:paused]"
        />
      ) : null}
      {media ? (
        <span className="relative h-16 w-28 shrink-0 overflow-hidden rounded-xl bg-surface-container-highest">{media}</span>
      ) : (
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-surface-container-highest text-on-surface">
          <Icon name={icon} size={20} />
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 block text-label font-semibold text-on-surface" title={title}>{title}</span>
        <span className="mt-0.5 block text-caption text-on-surface-variant">{message}</span>
        <span className="mt-2 flex">
          <Button size="sm" variant="primary" onClick={onAction}>{actionLabel}</Button>
        </span>
      </span>
      <button
        type="button"
        aria-label="Fechar convite"
        onClick={onDismiss}
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-on-surface-variant hover:bg-overlay/[0.06] hover:text-on-surface"
      >
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}
