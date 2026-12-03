import { useEffect, useState } from 'react';
import { DISCORD_SYNC_COUNTDOWN_SECONDS } from '../lib/discordSync';

interface Props {
  /** `countdown` entra sozinho ao zerar; `confirm` só entra se a pessoa pedir. */
  mode: 'countdown' | 'confirm';
  onJoin: () => void;
  onCancel: () => void;
}

/** Aviso do chamado do /telinha. Nunca entra em sala sem dar chance de cancelar. */
export default function DiscordInviteNotice({ mode, onJoin, onCancel }: Props) {
  const [left, setLeft] = useState(DISCORD_SYNC_COUNTDOWN_SECONDS);

  useEffect(() => {
    if (mode !== 'countdown') return;
    if (left <= 0) {
      onJoin();
      return;
    }
    const timer = window.setTimeout(() => setLeft((value) => value - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [mode, left, onJoin]);

  return (
    <div role="alert" className="fixed bottom-4 left-1/2 z-[80] flex w-[min(92vw,420px)] -translate-x-1/2 flex-col gap-2 rounded-xl border border-outline-variant/40 bg-surface-container-high px-4 py-3 shadow-xl">
      <span className="text-body font-medium leading-snug text-on-surface">
        {mode === 'countdown'
          ? `Chamado do Discord: entrando na sala da call em ${left}s`
          : 'Chamado do Discord: sua call abriu uma sala do Telinha'}
      </span>
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="rounded-lg px-3 py-2 text-label text-on-surface-variant cursor-pointer">Cancelar</button>
        <button type="button" onClick={onJoin} className="rounded-lg bg-primary px-3 py-2 text-label font-semibold text-on-primary cursor-pointer">Entrar agora</button>
      </div>
    </div>
  );
}
