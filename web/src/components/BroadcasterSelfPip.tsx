import { useEffect, useRef } from 'react';
import type { StreamPreviewSnapshot } from '../lib/types';
import { useModalClose } from '../lib/useModalClose';
import Icon from './ui/Icon';
import { AppTitlebar } from './ui/AppWindowControls';

export interface NativePipFrame {
  dataUrl: string;
  width: number;
  height: number;
}

interface BroadcasterSelfPipProps {
  open: boolean;
  onClose: () => void;
  /** Vídeo real. No modo nativo, null até a conexão local entregar o primeiro quadro. */
  localStream: MediaStream | null;
  nativeFrame: NativePipFrame | null;
  nativeMode: boolean;
  /** Fallback de `streamPreviews[myPeerId]` quando o evento `broadcaster-preview` ainda não chegou. */
  fallbackFrame?: StreamPreviewSnapshot | null;
  /** `thumb`: miniatura no painel de voz (lado esquerdo). `modal`: prévia grande em tempo real. */
  variant?: 'thumb' | 'modal';
  /** Só na miniatura: abre a prévia grande. */
  onExpand?: () => void;
  /** Preenche uma janela auxiliar mantendo a interface original da miniatura. */
  fillWindow?: boolean;
  /** Legado: coluna do chat. Equivale a `thumb`. */
  embedded?: boolean;
}

/**
 * Prévia da própria transmissão. Reusa o stream local num <video> (sem copiar a tela para canvas),
 * então a miniatura e a modal juntas custam quase nada. No modo nativo é o mesmo vídeo que os
 * espectadores recebem; o quadro JPEG do host só cobre a espera.
 */
export default function BroadcasterSelfPip({
  open,
  onClose,
  localStream,
  nativeFrame,
  nativeMode,
  fallbackFrame = null,
  variant,
  onExpand,
  fillWindow = false,
  embedded = false,
}: BroadcasterSelfPipProps) {
  const mode = variant ?? (embedded ? 'thumb' : 'modal');
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!open || !video || !localStream) return;
    video.srcObject = localStream;
    void video.play().catch(() => {});
    return () => {
      video.pause();
      video.srcObject = null;
    };
  }, [open, localStream]);

  if (!open) return null;

  const nativeFrameUrl = nativeFrame?.dataUrl?.trim() || null;
  const fallbackUrl = fallbackFrame?.dataUrl?.trim() || null;
  const nativeSrc = nativeFrameUrl ?? fallbackUrl;

  const picture = (
    <div className={`relative w-full bg-black ${fillWindow ? 'min-h-0 flex-1' : 'aspect-video'}`}>
      {nativeMode && !localStream ? (
        nativeSrc ? (
          <img
            src={nativeSrc}
            alt="Prévia da captura nativa"
            className="h-full w-full object-contain"
            width={nativeFrame?.width || fallbackFrame?.width}
            height={nativeFrame?.height || fallbackFrame?.height}
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-caption text-subtle">
            Aguardando captura…
          </div>
        )
      ) : (
        <video ref={videoRef} className="h-full w-full object-contain" muted autoPlay playsInline />
      )}
    </div>
  );

  if (mode === 'modal') {
    return <ExpandedPreview onClose={onClose}>{picture}</ExpandedPreview>;
  }

  return (
    <div className={fillWindow ? 'h-full w-full' : 'px-2 pb-1'}>
      <div
        role="group"
        aria-label="Prévia da minha transmissão"
        className={fillWindow ? 'flex h-full w-full flex-col bg-background overflow-hidden' : 'relative w-full rounded-xl border border-line-strong bg-background overflow-hidden animate-pop-in'}
      >
        {/* Na janela solta a barra tem faixa própria: por cima do vídeo ela sumia (a GPU pode
            desenhar o vídeo acima da página) e os botões não apareciam em conteúdo claro. */}
        {fillWindow && (
          <AppTitlebar className="h-9 shrink-0 border-b border-line-soft pl-1.5">
            <span className="pointer-events-none select-none truncate rounded-md px-2 py-0.5 text-micro font-semibold uppercase tracking-wider text-primary">
              ● Sua tela
            </span>
          </AppTitlebar>
        )}
        {picture}
        {!fillWindow && (
          <div className="absolute inset-x-0 top-0 z-10 flex h-9 items-center justify-between bg-gradient-to-b from-black/70 to-transparent px-1.5">
            <span className="rounded-md px-2 py-0.5 text-micro font-semibold uppercase tracking-wider text-primary">● Sua tela</span>
            {onExpand && (
              <button
                type="button"
                onClick={onExpand}
                aria-label="Expandir prévia"
                title="Expandir prévia"
                className="ml-auto flex h-6 w-6 items-center justify-center rounded-md bg-black/70 text-white/90 hover:bg-black/90 cursor-pointer transition-colors duration-quick ease-out"
              >
                <Icon name="fullscreen" size={14} />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Fechar prévia"
              title="Fechar prévia"
              className="flex h-6 w-6 items-center justify-center rounded-md bg-black/70 text-white/90 hover:bg-black/90 cursor-pointer transition-colors duration-quick ease-out"
            >
              <Icon name="close" size={14} />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function ExpandedPreview({ onClose, children }: { onClose: () => void; children: React.ReactNode }) {
  const { closing, requestClose } = useModalClose(onClose);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') requestClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [requestClose]);

  return (
    <div
      className={`fixed inset-0 z-50 flex items-center justify-center p-4 bg-surface-container-lowest/80 backdrop-blur-md ${closing ? 'animate-fade-out' : 'animate-fade-in'}`}
      onClick={(event) => { if (event.target === event.currentTarget) requestClose(); }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="self-preview-title"
        className={`w-full max-w-4xl rounded-2xl bg-surface-container-low border border-line shadow-modal overflow-hidden ${closing ? 'animate-pop-out' : 'animate-pop-in'}`}
      >
        <div className="flex items-center justify-between gap-3 h-panel-head px-5">
          <div className="flex items-center gap-2 min-w-0">
            <span className="relative flex h-2 w-2 shrink-0" aria-hidden>
              <span className="absolute inline-flex h-full w-full rounded-full bg-red-400 opacity-60 animate-ping motion-reduce:animate-none" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-red-400" />
            </span>
            <h2 id="self-preview-title" className="text-title font-semibold tracking-tight text-on-surface truncate">Sua tela ao vivo</h2>
          </div>
          <button
            type="button"
            onClick={requestClose}
            aria-label="Fechar prévia"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-on-surface-variant hover:text-on-surface hover:bg-overlay/[0.06] cursor-pointer transition-colors duration-quick ease-out"
          >
            <Icon name="close" size={18} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
