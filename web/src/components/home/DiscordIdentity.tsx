import type { DiscordProfile } from '../../lib/discordAccount';
import AvatarFace from '../AvatarFace';
import { DiscordIcon } from './BrandIcons';

interface DiscordIdentityProps {
  profile: DiscordProfile;
  busy: boolean;
  onDisconnect: () => void;
}

/** Conta já conectada: foto com o selo do Discord, nome e o status. */
export default function DiscordIdentity({ profile, busy, onDisconnect }: DiscordIdentityProps) {
  return (
    <div className="flex min-w-0 items-center gap-3.5">
      <span className="relative shrink-0">
        <AvatarFace nickname={profile.username} avatarUrl={profile.avatarUrl ?? undefined} className="h-11 w-11 rounded-full" />
        <span aria-hidden="true" className="absolute -bottom-1 -right-1 grid h-5 w-5 place-items-center rounded-full bg-[#5865f2] text-white ring-2 ring-surface-card">
          <DiscordIcon className="h-3 w-3" />
        </span>
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-callout font-semibold text-on-surface">{profile.username}</p>
        <p className="flex items-center gap-1.5 text-body font-medium text-primary">
          <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-primary" />
          Conectado ao Discord
        </p>
      </div>
      <button
        type="button"
        onClick={onDisconnect}
        disabled={busy}
        className="min-h-11 shrink-0 cursor-pointer text-body font-medium text-subtle hover:text-on-surface disabled:opacity-60"
      >
        {busy ? 'Desconectando...' : 'Desconectar'}
      </button>
    </div>
  );
}
