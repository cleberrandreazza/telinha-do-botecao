/** Quem dá para convidar: gente da sala que ainda não está na sessão (sem você). */
export function inviteCandidates<P extends { id: string }>(
  peers: readonly P[],
  participants: readonly string[],
  myPeerId: string,
): P[] {
  const inside = new Set(participants);
  return peers.filter((peer) => peer.id !== myPeerId && !inside.has(peer.id));
}

/** Quantas pessoas de cada canal de voz receberiam o convite. */
export function channelInviteCounts(
  channelIds: readonly string[],
  candidates: readonly { voiceChannelId?: string | null }[],
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const id of channelIds) counts[id] = 0;
  for (const peer of candidates) {
    const id = peer.voiceChannelId ?? null;
    if (id && id in counts) counts[id] += 1;
  }
  return counts;
}

/** Texto do resultado de um convite. */
export function inviteResultLabel(result: { count: number | null; message?: string }): string {
  if (result.count === null) return result.message ?? 'Não consegui enviar o convite.';
  if (result.count === 0) return 'Ninguém recebeu: quem você escolheu já está na sessão.';
  return result.count === 1 ? 'Convite enviado para 1 pessoa' : `Convite enviado para ${result.count} pessoas`;
}
