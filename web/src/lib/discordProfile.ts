/** Perfil da conta do Discord guardado no aparelho e a regra de quem vence: Discord conectado > perfil local. */

export interface DiscordProfile {
  username: string;
  avatarUrl?: string | null;
}

export interface RoomIdentity {
  nickname: string;
  avatarUrl?: string;
}

type ProfileStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export const DISCORD_PROFILE_KEY = 'telinha-discord-profile';

/** Só vale para a sessão em que foi lido: outra conta não herda o nome da anterior. */
export function readStoredDiscordProfile(storage: ProfileStorage, token: string): DiscordProfile | null {
  if (!token) return null;
  try {
    const stored = JSON.parse(storage.getItem(DISCORD_PROFILE_KEY) ?? 'null') as { token?: unknown; profile?: DiscordProfile } | null;
    const username = stored?.profile?.username;
    if (stored?.token !== token || typeof username !== 'string' || !username.trim()) return null;
    const avatarUrl = stored.profile?.avatarUrl;
    return { username, avatarUrl: typeof avatarUrl === 'string' ? avatarUrl : null };
  } catch {
    return null;
  }
}

export function storeDiscordProfile(storage: ProfileStorage, token: string, profile: DiscordProfile | null): void {
  try {
    if (token && profile) storage.setItem(DISCORD_PROFILE_KEY, JSON.stringify({ token, profile }));
    else storage.removeItem(DISCORD_PROFILE_KEY);
  } catch { /* storage indisponível */ }
}

/** Nick e foto andam juntos: nunca mistura o nome do Discord com a foto local. */
export function resolveIdentity(discord: DiscordProfile | null, local: RoomIdentity): RoomIdentity {
  const username = discord?.username.trim();
  if (!username) return local;
  return { nickname: username, avatarUrl: discord?.avatarUrl ?? undefined };
}
