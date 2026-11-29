import { useState } from 'react';
import { restartAsAdmin } from '../lib/discordPresence';

/** O Discord elevado bloqueia o pipe. O botão pede o UAC e só troca de processo se o usuário aceitar. */
export default function DiscordAdminNotice() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const restart = () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    void restartAsAdmin().then((message) => {
      if (message) {
        setError(message);
        setBusy(false);
      }
    });
  };

  return (
    <div className="flex flex-col items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2.5">
      <span className="text-[13px] font-medium leading-snug text-on-surface">O Discord está rodando como Administrador</span>
      <button
        type="button"
        onClick={restart}
        disabled={busy}
        className="rounded-lg bg-primary px-3 py-1.5 text-[12px] font-semibold text-on-primary cursor-pointer disabled:opacity-50"
      >
        {busy ? 'Aguardando permissão…' : 'Reiniciar como Administrador'}
      </button>
      {error && <span className="text-[11px] leading-snug text-amber-100">{error}</span>}
    </div>
  );
}
