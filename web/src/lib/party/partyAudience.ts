export type PartyAudience = 'room' | 'channel';

export function partyAudience(value: unknown): PartyAudience {
  return value === 'channel' ? 'channel' : 'room';
}

/** Sessão pública aparece para a sala. A de canal só aparece para quem está no canal dela. */
export function canSeeParty(
  party: { partyId: string; audience?: PartyAudience },
  voiceChannelId: string | null | undefined,
  channels: { id: string; kind: string; partyId?: string }[],
): boolean {
  if (party.audience !== 'channel') return true;
  if (!voiceChannelId) return false;
  const channel = channels.find((item) => item.id === voiceChannelId);
  return Boolean(channel && channel.kind === 'party' && channel.partyId === party.partyId);
}
