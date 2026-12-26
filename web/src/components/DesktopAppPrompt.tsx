import { useEffect, useRef } from 'react';
import {
  DESKTOP_APP_BENEFIT,
  DESKTOP_APP_DOWNLOAD_URL,
  DESKTOP_FIRST_OPEN_NOTICE,
  DESKTOP_SHARE_PROMPT,
  DESKTOP_VIEWER_HINT,
} from '../lib/desktopPrompt';
import { HoverHint } from './HoverHint';

import Icon from './ui/Icon';
const DOWNLOAD_LABEL = 'Baixar App Desktop (Windows)';

/** Aparece ao clicar em baixar: os dois avisos vêm antes, e o download só começa no "Entendi". */
export function DesktopDownloadModal({ onClose }: { onClose: () => void }) {
  const confirmRef = useRef<HTMLAnchorElement>(null);

  useEffect(() => {
    confirmRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 backdrop-blur-sm px-4 animate-fade-in"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="desktop-download-title"
        onClick={(event) => event.stopPropagation()}
        className="animate-pop-in w-full max-w-md rounded-2xl border border-outline-variant/30 bg-surface-container p-6 shadow-modal"
      >
        <div className="flex items-center gap-3">
          <span className="w-10 h-10 rounded-xl bg-primary-container/10 border border-primary-container/30 flex items-center justify-center text-primary">
            <Icon name="download" size={18} />
          </span>
          <div>
            <h2 id="desktop-download-title" className="text-callout font-semibold text-on-surface">
              App para Windows
            </h2>
            <p className="text-label text-on-surface-variant">Antes de baixar, dois avisos rápidos:</p>
          </div>
        </div>
        <ol className="mt-5 flex flex-col gap-4">
          <li className="flex gap-3">
            <span className="shrink-0 w-6 h-6 rounded-full bg-surface-container-high text-label font-bold text-on-surface flex items-center justify-center">1</span>
            <p className="text-body leading-relaxed text-on-surface-variant">{DESKTOP_FIRST_OPEN_NOTICE}</p>
          </li>
          <li className="flex gap-3">
            <span className="shrink-0 w-6 h-6 rounded-full bg-surface-container-high text-label font-bold text-on-surface flex items-center justify-center">2</span>
            <p className="text-body leading-relaxed text-on-surface-variant">
              Sem instalador. Se o Windows alertar, clique em <strong className="text-on-surface">Mais informações</strong> e depois em{' '}
              <strong className="text-on-surface">Executar assim mesmo</strong>.
            </p>
          </li>
        </ol>
        <div className="mt-6 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-10 px-4 rounded-xl text-body font-semibold text-on-surface-variant hover:text-on-surface hover:bg-overlay/[0.06] cursor-pointer transition-colors"
          >
            Cancelar
          </button>
          <a
            ref={confirmRef}
            href={DESKTOP_APP_DOWNLOAD_URL}
            target="_blank"
            rel="noopener noreferrer"
            onClick={onClose}
            className="inline-flex items-center gap-2 h-10 px-5 rounded-xl bg-gradient-to-r from-primary-container to-primary-container hover:from-primary-container-hover hover:to-primary-container-hover text-body font-bold text-slate-950"
          >
            <Icon name="download" size={16} />
            Entendi, baixar
          </a>
        </div>
      </div>
    </div>
  );
}

export function DesktopDownloadCapsule({ fullWidth = false, showHint = true }: { fullWidth?: boolean; showHint?: boolean }) {
  return (
    <div className={fullWidth ? 'flex w-full flex-col items-stretch gap-1' : 'inline-flex max-w-sm flex-col items-start gap-1'}>
      <HoverHint hint={`${DESKTOP_APP_BENEFIT} ${DESKTOP_FIRST_OPEN_NOTICE}`} className={fullWidth ? 'w-full' : ''} hideHint={!showHint}>
        <a
          href={DESKTOP_APP_DOWNLOAD_URL}
          className={`${fullWidth ? 'flex w-full justify-center' : 'inline-flex max-w-full'} items-center gap-2 rounded-full border border-primary-container/30 bg-surface/95 px-3 py-2 text-caption font-semibold text-primary shadow-modal backdrop-blur-xl hover:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/70`}
        >
          <Icon name="download" size={14} />
          <span className="truncate">{DOWNLOAD_LABEL}</span>
        </a>
      </HoverHint>
      <p className={`text-micro leading-snug text-subtle ${fullWidth ? 'text-center' : ''}`}>
        {DESKTOP_FIRST_OPEN_NOTICE}
      </p>
    </div>
  );
}

export function DesktopViewerHint({ onDismiss }: { onDismiss: () => void }) {
  return (
    <div
      role="status"
      className="flex max-w-md items-start gap-2 rounded-xl border border-overlay/10 bg-surface/95 px-3 py-2 text-label leading-snug text-on-surface shadow-modal backdrop-blur-xl"
    >
      <p className="min-w-0">
        {DESKTOP_VIEWER_HINT}.{' '}
        <a
          href={DESKTOP_APP_DOWNLOAD_URL}
          className="font-semibold text-primary underline decoration-primary-container/50 underline-offset-2"
        >
          {DOWNLOAD_LABEL}
        </a>
        . {DESKTOP_FIRST_OPEN_NOTICE}
      </p>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Fechar aviso do app desktop"
        className="shrink-0 text-outline hover:text-on-surface cursor-pointer [@media(pointer:coarse)]:-my-2 [@media(pointer:coarse)]:-mr-2 [@media(pointer:coarse)]:grid [@media(pointer:coarse)]:h-10 [@media(pointer:coarse)]:w-10 [@media(pointer:coarse)]:place-items-center"
      >
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}

export function DesktopSharePrompt({ onContinue }: { onContinue: () => void }) {
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 backdrop-blur-sm px-4 animate-fade-in">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="desktop-share-title"
        className="animate-pop-in w-full max-w-md rounded-2xl border border-outline-variant/30 bg-surface-container p-5 shadow-modal"
      >
        <h2 id="desktop-share-title" className="text-callout font-semibold text-on-surface">
          Transmita pelo app desktop
        </h2>
        <p className="mt-2 text-body leading-relaxed text-on-surface-variant">{DESKTOP_SHARE_PROMPT}</p>
        <p className="mt-2 text-label leading-relaxed text-on-surface-variant">{DESKTOP_FIRST_OPEN_NOTICE}</p>
        <div className="mt-5 flex flex-col gap-2">
          <a
            href={DESKTOP_APP_DOWNLOAD_URL}
            className="flex w-full items-center justify-center rounded-xl bg-gradient-to-r from-primary-container to-primary-container px-4 py-3 text-body font-bold text-slate-950 shadow-glow hover:from-primary hover:to-emerald-500"
          >
            Baixar App Windows (.exe)
          </a>
          <button
            type="button"
            onClick={onContinue}
            className="w-full rounded-xl border border-overlay/10 bg-transparent px-4 py-3 text-body font-medium text-on-surface-variant cursor-pointer hover:bg-overlay/5"
          >
            Continuar pelo navegador (máx. 720p)
          </button>
        </div>
      </div>
    </div>
  );
}
