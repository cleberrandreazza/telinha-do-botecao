import { friendlyCopy } from '../lib/friendlyMessage';
import { formatCode } from '../lib/utils';

import Icon from './ui/Icon';
import Button from './ui/Button';
import { AppTitlebar } from './ui/AppWindowControls';

interface ReconnectingProps {
  /** Código da sala que estamos tentando restaurar. */
  code: string;
  /** `connecting` = tentando voltar · `failed` = não deu (timeout ou erro). */
  status: 'connecting' | 'failed';
  /** Texto do erro, quando houver. */
  message?: string | null;
  /** Reenvia o `join-room` (só faz sentido quando a sala pode ainda existir). */
  onRetry?: () => void;
  /** Volta para o início e limpa a sessão salva. */
  onCancel: () => void;
  /** Desktop sem moldura do Windows: a tela cobre a barra da sala, então traz a própria. */
  titlebar?: boolean;
}

/**
 * Tela de reconexão automática: mostrada enquanto o app tenta restaurar a
 * sessão da sala depois de um F5 (código + apelido vindos do sessionStorage).
 * Depois de 6 s sem resposta vira estado de falha, com "Tentar de novo" e
 * "Voltar ao início".
 */
export default function Reconnecting({
  code,
  status,
  message,
  onRetry,
  onCancel,
  titlebar = false,
}: ReconnectingProps) {
  const failed = status === 'failed';

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed inset-0 z-[70] flex items-center justify-center px-6 bg-black/75 backdrop-blur-sm animate-fade-in"
    >
      {titlebar && <AppTitlebar className="absolute inset-x-0 top-0 h-9 px-3" />}

      <div className="relative z-10 w-full max-w-sm text-center flex flex-col items-center">
        {failed ? (
          /* ── Estado de falha ── */
          <>
            <div className="mb-5 w-16 h-16 rounded-2xl bg-surface-card border border-amber-500/30 flex items-center justify-center shadow-float">
              <Icon name="cloud_off" size={32} className="text-amber-400" />
            </div>

            <h1 className="font-headline-md text-title text-on-surface font-semibold leading-tight">
              Não conseguimos voltar para a sala
            </h1>

            <p className="mt-2 font-body-md text-body text-on-surface-variant">
              {message ? friendlyCopy(message).body : 'Ela pode ter sido encerrada ou a conexão caiu.'}
            </p>

            <div className="mt-6 flex flex-col sm:flex-row gap-2 w-full justify-center">
              {onRetry && (
                <Button variant="primary" icon="sync" onClick={onRetry}>
                  Tentar de novo
                </Button>
              )}
              <Button variant="secondary" onClick={onCancel}>
                Voltar ao início
              </Button>
            </div>
          </>
        ) : (
          /* ── Tentando reconectar ── */
          <>
            <div className="mb-5 w-16 h-16 rounded-2xl bg-surface-card border border-primary-container/30 flex items-center justify-center shadow-float">
              <Icon name="sync" size={32} className="text-primary animate-spin" />
            </div>

            <h1 className="font-headline-md text-title text-on-surface font-semibold leading-tight">
              Reconectando à sala {code ? formatCode(code) : ''}…
            </h1>

            <p className="mt-2 font-body-md text-body text-on-surface-variant">
              Restaurando sua sessão.
            </p>

            <Button variant="secondary" onClick={onCancel} className="mt-6">
              Cancelar
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
