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

export function DesktopDownloadCard() {
  return (
    <section className="mt-4 w-full rounded-2xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-left shadow-float shadow-emerald-950/20">
      <div className="flex items-center gap-4">
        <div className="min-w-0 flex-1">
          <h2 className="text-body font-bold text-emerald-300">App Desktop para Windows (Portátil)</h2>
          <p className="mt-1 text-label leading-snug text-slate-300">
            Transmissão nativa 1080p/60fps, áudio isolado por programa e distribuição P2P para até 50 pessoas
          </p>
          <p className="mt-2 text-caption leading-snug text-subtle">
            {DESKTOP_FIRST_OPEN_NOTICE}
          </p>
          <p className="mt-1 text-caption leading-snug text-subtle">
            Sem instalador. Se o Windows alertar, clique em &apos;Mais informações&apos; e depois em &apos;Executar assim mesmo&apos;.
          </p>
        </div>
        <a
          href={DESKTOP_APP_DOWNLOAD_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex shrink-0 items-center justify-center self-center rounded-xl bg-gradient-to-r from-emerald-500 to-emerald-600 px-4 py-3 text-body font-bold leading-none text-slate-950 shadow-glow hover:from-emerald-400 hover:to-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70"
        >
          Baixar .exe
        </a>
      </div>
    </section>
  );
}

export function DesktopDownloadCapsule({ fullWidth = false, showHint = true }: { fullWidth?: boolean; showHint?: boolean }) {
  return (
    <div className={fullWidth ? 'flex w-full flex-col items-stretch gap-1' : 'inline-flex max-w-sm flex-col items-start gap-1'}>
      <HoverHint hint={`${DESKTOP_APP_BENEFIT} ${DESKTOP_FIRST_OPEN_NOTICE}`} className={fullWidth ? 'w-full' : ''} hideHint={!showHint}>
        <a
          href={DESKTOP_APP_DOWNLOAD_URL}
          className={`${fullWidth ? 'flex w-full justify-center' : 'inline-flex max-w-full'} items-center gap-2 rounded-full border border-emerald-500/30 bg-surface/95 px-3 py-2 text-caption font-semibold text-emerald-300 shadow-modal backdrop-blur-xl hover:border-emerald-400/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70`}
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
      className="flex max-w-md items-start gap-2 rounded-xl border border-white/10 bg-surface/95 px-3 py-2 text-label leading-snug text-on-surface shadow-modal backdrop-blur-xl"
    >
      <p className="min-w-0">
        {DESKTOP_VIEWER_HINT}.{' '}
        <a
          href={DESKTOP_APP_DOWNLOAD_URL}
          className="font-semibold text-emerald-300 underline decoration-emerald-500/50 underline-offset-2"
        >
          {DOWNLOAD_LABEL}
        </a>
        . {DESKTOP_FIRST_OPEN_NOTICE}
      </p>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Fechar aviso do app desktop"
        className="shrink-0 text-outline hover:text-on-surface cursor-pointer"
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
            className="flex w-full items-center justify-center rounded-xl bg-gradient-to-r from-emerald-500 to-emerald-600 px-4 py-3 text-body font-bold text-slate-950 shadow-glow hover:from-emerald-400 hover:to-emerald-500"
          >
            Baixar App Windows (.exe)
          </a>
          <button
            type="button"
            onClick={onContinue}
            className="w-full rounded-xl border border-white/10 bg-transparent px-4 py-3 text-body font-medium text-on-surface-variant cursor-pointer hover:bg-white/5"
          >
            Continuar pelo navegador (máx. 720p)
          </button>
        </div>
      </div>
    </div>
  );
}
