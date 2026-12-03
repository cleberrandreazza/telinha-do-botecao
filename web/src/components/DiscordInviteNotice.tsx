interface Props {
  onJoin: () => void;
  onCancel: () => void;
}

/** Chave do /telinha encontrada na área de transferência: só entra se a pessoa confirmar. */
export default function DiscordInviteNotice({ onJoin, onCancel }: Props) {
  return (
    <div role="alert" className="fixed bottom-4 left-1/2 z-[80] flex w-[min(92vw,420px)] -translate-x-1/2 flex-col gap-2 rounded-xl border border-outline-variant/40 bg-surface-container-high px-4 py-3 shadow-xl">
      <span className="text-body font-medium leading-snug text-on-surface">Chave do Discord copiada: entrar na sala do Telinha?</span>
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="rounded-lg px-3 py-2 text-label text-on-surface-variant cursor-pointer">Agora não</button>
        <button type="button" onClick={onJoin} className="rounded-lg bg-primary px-3 py-2 text-label font-semibold text-on-primary cursor-pointer">Entrar</button>
      </div>
    </div>
  );
}
