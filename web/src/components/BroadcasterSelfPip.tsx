import { useEffect, useRef } from 'react';
import type { StreamPreviewSnapshot } from '../lib/types';

export interface NativePipFrame {
  dataUrl: string;
  width: number;
  height: number;
}

interface BroadcasterSelfPipProps {
  open: boolean;
  onClose: () => void;
  localStream: MediaStream | null;
  nativeFrame: NativePipFrame | null;
  nativeMode: boolean;
  /** Fallback de `streamPreviews[myPeerId]` quando o evento `broadcaster-preview` ainda não chegou. */
  fallbackFrame?: StreamPreviewSnapshot | null;
  /** Dentro da coluna do chat, acima do campo de mensagem. */
  embedded?: boolean;
}

/** Prévia da própria transmissão (coluna do chat ou flutuante legado). */
export default function BroadcasterSelfPip({
  open,
  onClose,
  localStream,
  nativeFrame,
  nativeMode,
  fallbackFrame = null,
  embedded = false,
}: BroadcasterSelfPipProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!open || nativeMode || !video || !localStream) return;
    video.srcObject = localStream;
    void video.play().catch(() => {});
    return () => {
      video.pause();
      video.srcObject = null;
    };
  }, [open, nativeMode, localStream]);

  if (!open) return null;

  const nativeFrameUrl = nativeFrame?.dataUrl?.trim() || null;
  const fallbackUrl = fallbackFrame?.dataUrl?.trim() || null;
  const nativeSrc = nativeFrameUrl ?? fallbackUrl;

  const shellClass = embedded
    ? 'pointer-events-auto w-full rounded-xl border border-line-strong bg-background/95 shadow-float overflow-hidden shrink-0 mb-2'
    : 'pointer-events-auto fixed bottom-24 right-3 z-[45] w-72 max-w-[calc(100vw-1.5rem)] rounded-xl border border-line-strong bg-background/95 shadow-modal backdrop-blur-md overflow-hidden';

  return (
    <div
      className={shellClass}
      role="dialog"
      aria-label="Prévia da minha transmissão"
    >
      <div className="relative aspect-video w-full bg-black">
        {nativeMode ? (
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
          <video
            ref={videoRef}
            className="h-full w-full object-contain"
            muted
            autoPlay
            playsInline
          />
        )}
        <span className="absolute left-2 top-2 rounded-lg bg-black/70 px-2 py-0.5 text-micro font-semibold uppercase tracking-wider text-emerald-400">
          ● SUA TELA
        </span>
        <button
          type="button"
          onClick={onClose}
          className="absolute right-2 top-2 rounded-lg bg-black/70 px-2 py-0.5 text-caption text-on-surface hover:bg-black/90 cursor-pointer"
        >
          Fechar
        </button>
      </div>
    </div>
  );
}