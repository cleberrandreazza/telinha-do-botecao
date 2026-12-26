/** Servidor do Discord dono da sala: aparece no botão de sincronizar. */
export interface DiscordGuild {
  name: string;
  /** Sem foto no Discord, o botão mostra o logo do Discord. */
  iconUrl?: string;
}

/** Lê o servidor enviado pela sinalização. A foto só vale vinda da CDN do Discord. */
export function parseDiscordGuild(value: unknown): DiscordGuild | null {
  if (!value || typeof value !== 'object') return null;
  const { name, iconUrl } = value as { name?: unknown; iconUrl?: unknown };
  if (typeof name !== 'string' || !name.trim()) return null;
  const guild: DiscordGuild = { name: name.trim().slice(0, 100) };
  if (typeof iconUrl === 'string' && /^https:\/\/cdn\.discordapp\.com\/icons\/\d{17,22}\/(?:a_)?[a-f0-9]{2,64}\.png\?size=\d{2,4}$/i.test(iconUrl)) {
    guild.iconUrl = iconUrl;
  }
  return guild;
}
