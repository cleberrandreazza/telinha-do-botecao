import Button from './ui/Button';
import Icon from './ui/Icon';

export interface InviteNoticeProps {
  /** Nome do ícone em `ui/Icon`. */
  icon?: string;
  title: string;
  message: string;
  actionLabel: string;
  onAction: () => void;
  onDismiss: () => void;
}

/** Convite flutuante com uma ação. O texto e o ícone vêm de quem usa. */
export default function InviteNotice({
  icon = 'info',
  title,
  message,
  actionLabel,
  onAction,
  onDismiss,
}: InviteNoticeProps) {
  return (
    <div
      role="status"
      className="pointer-events-auto flex w-full items-start gap-3 rounded-2xl border border-line bg-surface/95 p-3 shadow-modal backdrop-blur-xl"
    >
      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-surface-container-highest text-on-surface">
        <Icon name={icon} size={20} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-label font-semibold text-on-surface">{title}</span>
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
