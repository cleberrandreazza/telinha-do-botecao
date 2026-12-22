import type { ChatMessage } from '../lib/types';
import { chatFileStep, formatFileSize, type ChatFileStep } from '../lib/chatFileView';
import { revealChatFile } from '../lib/chatFileSave';
import Icon from './ui/Icon';
import IconButton from './ui/IconButton';

const ICONS: Record<ChatFileStep, string> = {
  own: 'draft',
  idle: 'draft',
  connecting: 'progress_activity',
  downloading: 'download',
  done: 'check_circle',
  failed: 'error',
  gone: 'draft_off',
};

interface ChatFileCardProps {
  message: ChatMessage;
  own: boolean;
  senderPresent: boolean;
  onDownload: (message: ChatMessage) => void;
  onCancel: (message: ChatMessage) => void;
}

/** Arquivo no chat: mesma altura em todas as etapas, para a conversa não pular durante o download. */
export default function ChatFileCard({ message, own, senderPresent, onDownload, onCancel }: ChatFileCardProps) {
  const file = message.attachment;
  if (!file) return null;
  const step = chatFileStep(message, { own, senderPresent });
  const sender = message.nickname || 'quem enviou';
  const progress = Math.min(100, message.downloadProgress ?? 0);
  const path = message.downloadPath;
  const detail: Record<ChatFileStep, string> = {
    own: `${formatFileSize(file.size)} · enviado por você`,
    idle: formatFileSize(file.size),
    connecting: `Conectando a ${sender}…`,
    downloading: `${formatFileSize((file.size * progress) / 100)} de ${formatFileSize(file.size)}`,
    done: `Baixado · ${formatFileSize(file.size)}`,
    failed: 'O download falhou',
    gone: `Indisponível: ${sender} saiu da sala`,
  };
  const action = step === 'idle' ? { label: 'Baixar', run: () => onDownload(message) }
    : step === 'failed' ? { label: 'Tentar de novo', run: () => onDownload(message) }
    : step === 'done' && path ? { label: 'Abrir pasta', run: () => void revealChatFile(path).catch(() => {}) }
    : step === 'done' && senderPresent ? { label: 'Baixar de novo', run: () => onDownload(message) }
    : null;
  const tone = step === 'done' ? 'text-primary' : step === 'failed' ? 'text-error' : 'text-subtle';

  return (
    <div className={`relative mt-2 flex h-[52px] items-center gap-2 overflow-hidden rounded-lg border border-line bg-surface-container pl-3 pr-2 ${step === 'gone' ? 'opacity-70' : ''}`}>
      <Icon name={ICONS[step]} size={18} className={`shrink-0 ${tone} ${step === 'connecting' ? 'animate-spin' : ''}`} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-label font-medium text-on-surface">{file.name}</p>
        <p className={`truncate text-caption tabular-nums ${tone}`}>{detail[step]}</p>
      </div>
      {(step === 'connecting' || step === 'downloading') && (
        <IconButton icon="close" label="Cancelar download" size="sm" onClick={() => onCancel(message)} />
      )}
      {action && (
        <button
          type="button"
          onClick={action.run}
          className="h-7 shrink-0 cursor-pointer rounded-md px-2 text-label font-semibold text-primary transition-colors hover:bg-primary/10"
        >
          {action.label}
        </button>
      )}
      {step === 'downloading' && (
        <span
          role="progressbar"
          aria-label={`Baixando ${file.name}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progress}
          className="absolute bottom-0 left-0 h-[3px] bg-primary"
          style={{ width: `${progress}%` }}
        />
      )}
      <span className="sr-only" role="status">
        {step === 'done' ? `${file.name} baixado` : step === 'failed' ? `O download de ${file.name} falhou` : ''}
      </span>
    </div>
  );
}
