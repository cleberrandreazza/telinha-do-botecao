
import Icon from './ui/Icon';
import { FeedbackBanner } from './ui/FeedbackBanner';

interface DesktopUpdateNoticeProps {
  currentVersion: string;
  version: string | null;
  installing: boolean;
  progress: number | null;
  error: string | null;
  onRetry: () => void;
  /** Deixar para depois quando a instalação falhou ou a senha foi cancelada (Linux). */
  onPostpone?: (() => void) | null;
  /** O sistema pede a senha depois do download (Linux). */
  asksPassword?: boolean;
}

/** Troca obrigatória do app desktop. Não há como dispensar: a instalação começa sozinha. */
export default function DesktopUpdateNotice({
  currentVersion,
  version,
  installing,
  progress,
  error,
  onRetry,
  onPostpone = null,
  asksPassword = false,
}: DesktopUpdateNoticeProps) {
  const percent = progress === null ? null : Math.min(100, Math.round(progress * 100));
  const next = version ? `versão ${version}` : 'versão nova';

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-background/95 px-4 animate-fade-in"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="desktop-update-title"
    >
      <div className="animate-pop-in w-full max-w-md rounded-2xl border border-primary/40 bg-surface-container-low p-6 text-on-surface shadow-modal">
        <div className="flex items-center gap-2">
          <Icon name="system_update" size={22} className="text-primary" />
          <h2 id="desktop-update-title" className="text-title font-semibold">Atualização obrigatória</h2>
        </div>
        <p className="mt-3 text-body leading-relaxed text-on-surface-variant">
          Este aplicativo está na versão {currentVersion}. Para continuar, ele vai instalar a {next} e abrir de novo.
        </p>
        {installing && (
          <div className="mt-4">
            <div className="h-1.5 overflow-hidden rounded-full bg-overlay/10">
              <div
                className="h-full rounded-full bg-primary transition-[width]"
                style={{ width: percent === null ? '40%' : `${percent}%` }}
              />
            </div>
            <p className="mt-2 text-label text-on-surface-variant">
              {asksPassword && percent === 100 ? 'Instalando… o sistema vai pedir a sua senha.'
                : percent === null ? 'Baixando…' : `Baixando ${percent}%`}
            </p>
          </div>
        )}
        {!installing && !error && (
          <p className="mt-4 text-body text-on-surface-variant">Preparando a atualização…</p>
        )}
        {error && (
          <div className="mt-4 flex flex-col items-start gap-3">
            <FeedbackBanner tone="error" message={error} />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={onRetry}
                className="h-9 rounded-full bg-primary px-4 text-body font-semibold text-on-primary cursor-pointer"
              >
                Tentar novamente
              </button>
              {onPostpone && (
                <button
                  type="button"
                  onClick={onPostpone}
                  className="h-9 rounded-full px-4 text-body font-semibold text-on-surface-variant cursor-pointer"
                >
                  Agora não
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
