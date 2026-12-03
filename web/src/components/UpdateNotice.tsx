
import Icon from './ui/Icon';interface UpdateNoticeProps {
  onUpdate: () => void;
  onDismiss: () => void;
}

/** Aviso de deploy. Não recarrega sozinho: a live só cai se a pessoa pedir. */
export default function UpdateNotice({ onUpdate, onDismiss }: UpdateNoticeProps) {
  return (
    <div
      role="status"
      className="fixed top-3 left-1/2 z-[80] -translate-x-1/2 flex items-center gap-3 max-w-[calc(100vw-1.5rem)] rounded-full border border-primary/40 bg-background/95 px-3 py-2 text-on-surface shadow-float backdrop-blur-md"
    >
      <Icon name="system_update" size={18} className="text-primary shrink-0" />
      <p className="text-body font-medium leading-none whitespace-nowrap">Nova versão disponível</p>
      <button
        type="button"
        onClick={onUpdate}
        className="h-8 px-3 rounded-full bg-primary text-on-primary text-label font-semibold cursor-pointer focus-visible:ring-2 focus-visible:ring-primary/60"
      >
        Atualizar
      </button>
      <button
        type="button"
        onClick={onDismiss}
        className="h-8 px-3 rounded-full border border-overlay/15 text-label font-medium text-on-surface/80 cursor-pointer focus-visible:ring-2 focus-visible:ring-primary/60"
      >
        Depois
      </button>
    </div>
  );
}
