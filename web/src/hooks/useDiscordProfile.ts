import { useEffect, useState } from 'react';
import { DISCORD_ACCOUNT_EVENT, DISCORD_PROFILE_EVENT, peekDiscordProfile } from '../lib/discordAccount';

/** Perfil da conta do Discord conectada, ou `null`. Acompanha conectar, desconectar e atualizar. */
export function useDiscordProfile() {
  const [profile, setProfile] = useState(() => peekDiscordProfile());
  useEffect(() => {
    const sync = () => setProfile(peekDiscordProfile());
    sync();
    window.addEventListener(DISCORD_ACCOUNT_EVENT, sync);
    window.addEventListener(DISCORD_PROFILE_EVENT, sync);
    return () => {
      window.removeEventListener(DISCORD_ACCOUNT_EVENT, sync);
      window.removeEventListener(DISCORD_PROFILE_EVENT, sync);
    };
  }, []);
  return profile;
}
