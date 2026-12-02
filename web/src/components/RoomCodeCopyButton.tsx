import { useCallback, useState } from 'react';
import { HoverHint } from './HoverHint';

interface RoomCodeCopyButtonProps {
  roomCode: string;
  className?: string;
  /** Versão recolhida: só ícone, útil na sidebar estreita. */
  compact?: boolean;
  /** Card de hover. O chat da sala deixa desligado. */
  showHint?: boolean;
}

export default function RoomCodeCopyButton({
  roomCode,
  className = '',
  compact = false,
  showHint = true,
}: RoomCodeCopyButtonProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(roomCode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      /* ignore */
    }
  }, [roomCode]);

  if (compact) {
    return (
      <HoverHint hint={copied ? 'Código copiado!' : `Copiar código ${roomCode}`} hideHint={!showHint}>
        <button
          type="button"
          onClick={handleCopy}
          className={`w-9 h-9 rounded-lg flex items-center justify-center text-on-surface-variant hover:text-primary hover:bg-surface-container-high border border-outline-variant/20 cursor-pointer ${className}`}
          aria-label={`Copiar código da sala ${roomCode}`}
        >
          <span className="material-symbols-outlined text-[18px]">{copied ? 'check' : 'content_copy'}</span>
        </button>
      </HoverHint>
    );
  }

  return (
    <HoverHint hint={copied ? 'Código copiado!' : 'Copiar código da sala'} className="w-full min-w-0" hideHint={!showHint}>
      <button
        type="button"
        onClick={handleCopy}
        className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-surface-container/60 hover:bg-surface-container-high/60 border border-outline-variant/20 transition-colors group/code min-w-0 cursor-pointer ${className}`}
      >
        <span className="material-symbols-outlined text-[14px] text-outline group-hover/code:text-primary transition-colors shrink-0">
          {copied ? 'check' : 'content_copy'}
        </span>
        <span className="font-body text-[11px] text-on-surface-variant font-semibold tracking-wider truncate">
          {roomCode}
        </span>
      </button>
    </HoverHint>
  );
}