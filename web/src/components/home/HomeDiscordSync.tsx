import { useState } from 'react';
import type { DiscordProfile } from '../../lib/discordAccount';
import { DISCORD_BOT_INVITE_URL } from '../../lib/discordBot';
import { DISCORD_SYNC_MESSAGES, type DiscordSyncResult } from '../../lib/discordFollow';
import { DiscordIcon } from './BrandIcons';

interface HomeDiscordSyncProps {
  profile: DiscordProfile | null;
  busy: boolean;
  error: string | null;
  /** O navegador já abriu para autorizar; o retorno chega por `telinha://`. */
  waiting: boolean;
  onConnect: () => void;
  onSync?: () => Promise<DiscordSyncResult>;
}

/** Só no app: um botão do Discord. Sem conta, conecta; com conta, entra na sala da call. */
export default function HomeDiscordSync({ profile, busy, error, waiting, onConnect, onSync }: HomeDiscordSyncProps) {
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);

  const sync = async () => {
    if (!onSync) return;
    setSyncing(true);
    setSyncError(null);
    const result = await onSync().catch((): DiscordSyncResult => 'failed');
    setSyncing(false);
    if (result !== 'ok') setSyncError(DISCORD_SYNC_MESSAGES[result]);
  };

  const working = profile ? syncing : busy;
  const label = profile
    ? syncing ? 'Sincronizando...' : 'Sincronizar com o Discord'
    : waiting ? 'Tentar conectar de novo' : 'Conectar com o Discord';
  const hint = profile
    ? 'Entra na sala da call em que você está.'
    : waiting ? 'Autorize no navegador e volte para o Telinha.' : 'Conecte uma vez e entre na sala da sua call sem código.';
  const shownError = profile ? syncError : error;

  return (
    <div className="flex flex-col">
      <button
        type="button"
        onClick={() => (profile ? void sync() : onConnect())}
        disabled={working}
        aria-busy={working || undefined}
        className="flex h-12 w-full items-center justify-center gap-2.5 rounded-xl bg-[#5865f2] px-5 font-semibold text-white transition-colors hover:bg-[#4752d8] disabled:cursor-not-allowed disabled:opacity-60"
      >
        <DiscordIcon className="h-5 w-5 shrink-0" />
        {label}
      </button>
      {shownError ? (
        <p role="alert" className="mt-2 text-center text-sm text-red-300">{shownError}</p>
      ) : (
        <p className="mt-2 text-center text-sm text-subtle">{hint}</p>
      )}
      <p className="mt-1 text-center text-sm text-subtle">
        Precisa do bot no servidor.{' '}
        <a href={DISCORD_BOT_INVITE_URL} target="_blank" rel="noopener noreferrer" className="font-medium text-on-surface underline decoration-line-strong underline-offset-4 hover:decoration-primary">
          Adicionar o bot
        </a>
      </p>
    </div>
  );
}
