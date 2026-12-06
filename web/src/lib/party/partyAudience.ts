export type PartyAudience = 'room' | 'channel';

export function partyAudience(value: unknown): PartyAudience {
  return value === 'channel' ? 'channel' : 'room';
}

/** Sessão pública aparece para a sala. A de canal só aparece para quem está no canal dela. Quem criou continua vendo, mesmo sem entrar nesse canal. */
export function canSeeParty(
  party: { partyId: string; audience?: PartyAudience; channelId?: string; createdById?: string },
  voiceChannelId: string | null | undefined,
  channels: { id: string; kind: string; partyId?: string }[],
  viewerId?: string | null,
): boolean {
  if (viewerId && party.createdById === viewerId) return true;
  if (party.audience !== 'channel') return true;
  if (!voiceChannelId) return false;
  if (party.channelId) return voiceChannelId === party.channelId;
  const channel = channels.find((item) => item.id === voiceChannelId);
  return Boolean(channel && channel.kind === 'party' && channel.partyId === party.partyId);
}
