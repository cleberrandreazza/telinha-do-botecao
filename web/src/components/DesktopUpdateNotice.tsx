interface DesktopUpdateNoticeProps {
  currentVersion: string;
  version: string | null;
  installing: boolean;
  progress: number | null;
  error: string | null;
  onRetry: () => void;
}

/** Troca obrigatória do .exe. Não há como dispensar: a instalação começa sozinha. */
export default function DesktopUpdateNotice({
  currentVersion,
  version,
  installing,
  progress,
  error,
  onRetry,
}: DesktopUpdateNoticeProps) {
  const percent = progress === null ? null : Math.min(100, Math.round(progress * 100));
  const next = version ? `versão ${version}` : 'versão nova';

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-[#0c0e13]/95 px-4"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="desktop-update-title"
    >
      <div className="w-full max-w-md rounded-2xl border border-primary/40 bg-[#12151c] p-6 text-on-surface shadow-[0_16px_48px_rgba(0,0,0,0.45)]">
        <div className="flex items-center gap-2">
          <span className="material-symbols-outlined text-primary text-[22px] leading-none" aria-hidden="true">system_update</span>
          <h2 id="desktop-update-title" className="text-[18px] font-semibold">Atualização obrigatória</h2>
        </div>
        <p className="mt-3 text-[14px] leading-relaxed text-on-surface-variant">
          Este aplicativo está na versão {currentVersion}. Para continuar, ele vai instalar a {next} e abrir de novo.
        </p>
        {installing && (
          <div className="mt-4">
            <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full rounded-full bg-primary transition-[width]"
                style={{ width: percent === null ? '40%' : `${percent}%` }}
              />
            </div>
            <p className="mt-2 text-[12px] text-on-surface-variant">
              {percent === null ? 'Baixando…' : `Baixando ${percent}%`}
            </p>
          </div>
        )}
        {!installing && !error && (
          <p className="mt-4 text-[13px] text-on-surface-variant">Preparando a atualização…</p>
        )}
        {error && (
          <div className="mt-4 flex flex-col items-start gap-3">
            <p className="text-[13px] leading-snug text-amber-200">{error}</p>
            <button
              type="button"
              onClick={onRetry}
              className="h-9 rounded-full bg-primary px-4 text-[13px] font-semibold text-on-primary cursor-pointer"
            >
              Tentar novamente
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
