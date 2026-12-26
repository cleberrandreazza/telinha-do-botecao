import { useCallback, useEffect, useState } from 'react';
import {
  DISCORD_ACCOUNT_EVENT,
  disconnectDiscord,
  fetchDiscordProfile,
  peekDiscordProfile,
  readDiscordSessionToken,
  startDiscordLogin,
  type DiscordProfile,
} from '../lib/discordAccount';
import { DISCORD_SYNC_MESSAGES, type DiscordSyncResult } from '../lib/discordFollow';
import { isTauriDesktop } from '../lib/utils';
import AvatarFace from './AvatarFace';
import Button from './ui/Button';

type State = 'loading' | 'out' | 'in';

/** Conectar e desconectar a conta do Discord (a mesma sessão usada pelos links de sala do Discord). */
export default function DiscordAccountSection({ connectLabel = 'Conectar', onSync }: {
  connectLabel?: string;
  /** Com ele, a conta conectada ganha o botão que entra na sala do canal de voz. */
  onSync?: () => Promise<DiscordSyncResult>;
}) {
  const [state, setState] = useState<State>(() => (peekDiscordProfile() ? 'in' : readDiscordSessionToken() ? 'loading' : 'out'));
  const [profile, setProfile] = useState<DiscordProfile | null>(() => peekDiscordProfile());
  const [waiting, setWaiting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!readDiscordSessionToken()) {
      setProfile(null);
      setState('out');
      return;
    }
    const next = await fetchDiscordProfile();
    setProfile(next);
    setState(next ? 'in' : 'out');
    if (next) setWaiting(false);
  }, []);

  useEffect(() => {
    void refresh();
    const onChange = () => void refresh();
    window.addEventListener(DISCORD_ACCOUNT_EVENT, onChange);
    return () => window.removeEventListener(DISCORD_ACCOUNT_EVENT, onChange);
  }, [refresh]);

  const connect = async () => {
    setBusy(true);
    setError(null);
    try {
      await startDiscordLogin();
      if (isTauriDesktop()) setWaiting(true);
    } catch {
      setError('Não consegui abrir o navegador para entrar no Discord.');
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    setBusy(true);
    setError(null);
    await disconnectDiscord();
    setBusy(false);
  };

  const sync = async () => {
    if (!onSync) return;
    setSyncing(true);
    setSyncError(null);
    const result = await onSync().catch((): DiscordSyncResult => 'failed');
    setSyncing(false);
    if (result !== 'ok') setSyncError(DISCORD_SYNC_MESSAGES[result]);
  };

  const name = profile?.username ?? 'Discord';

  return (
    <div data-setting="discord-account" className="flex flex-wrap items-center gap-3 p-3 rounded-xl bg-surface-container/60 border border-outline-variant/30">
      {state === 'in' ? (
        <AvatarFace nickname={name} avatarUrl={profile?.avatarUrl ?? undefined} className="h-10 w-10 shrink-0 rounded-full" initialsClassName="text-label font-bold" />
      ) : (
        <span aria-hidden className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-surface-container-high text-outline text-title font-semibold">D</span>
      )}
      <div className="min-w-0 flex-1">
        <p className="font-body-md text-body font-medium text-on-surface leading-tight truncate">
          {state === 'in' ? `Conectado como ${name}` : 'Conta do Discord'}
        </p>
        <p className="text-caption pt-0.5 text-on-surface-variant">
          {state === 'loading'
            ? 'Verificando a conexão…'
            : state === 'in'
              ? 'Usada para entrar nas salas ligadas aos canais de voz do Discord.'
              : waiting
                ? 'Autorize no navegador e volte para o Telinha.'
                : 'Conecte para entrar nas salas dos canais de voz do Discord sem refazer o login.'}
        </p>
        {error && <p role="alert" className="text-caption pt-1 text-red-300">{error}</p>}
      </div>
      {state === 'in' ? (
        <Button size="sm" variant="secondary" loading={busy} onClick={() => void disconnect()} className="shrink-0 max-sm:min-h-11 max-sm:basis-full">Desconectar</Button>
      ) : (
        <Button size="sm" variant="primary" loading={busy} disabled={state === 'loading'} onClick={() => void connect()} className="shrink-0 max-sm:min-h-11 max-sm:basis-full">
          {waiting ? 'Tentar de novo' : connectLabel}
        </Button>
      )}
      {state === 'in' && onSync && (
        <div className="basis-full space-y-2">
          <Button fullWidth variant="secondary" icon="sync" loading={syncing} onClick={() => void sync()}>
            Sincronizar com o Discord
          </Button>
          {syncError && <p role="alert" className="text-caption text-red-300">{syncError}</p>}
        </div>
      )}
    </div>
  );
}
