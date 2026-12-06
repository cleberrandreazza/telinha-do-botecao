import { canSeeParty, type PartyAudience } from './partyAudience.ts';

/** Contexto para tirar da lista quem não consegue entrar nesta sessão. */
export interface InviteEligibility {
  partyId: string;
  audience?: PartyAudience;
  channelId?: string;
  createdById?: string;
  kicks?: readonly { peerId: string; until: number | null }[];
  channels?: readonly { id: string; kind: string; partyId?: string }[];
  now?: number;
}

function kickBlocks(kicks: InviteEligibility['kicks'], peerId: string, now: number): boolean {
  if (!kicks) return false;
  for (const kick of kicks) {
    if (kick.peerId !== peerId) continue;
    if (kick.until == null || kick.until > now) return true;
  }
  return false;
}

/**
 * Quem dá para convidar: gente da sala que ainda não está na sessão (sem você),
 * que não está expulsa ou banida, e que consegue ver a sessão.
 * Ausente não esconde ninguém de uma sessão da sala. O anfitrião sempre vê a de canal.
 */
export function inviteCandidates<P extends { id: string; voiceChannelId?: string | null }>(
  peers: readonly P[],
  participants: readonly string[],
  myPeerId: string,
  eligibility?: InviteEligibility,
): P[] {
  const inside = new Set(participants);
  const now = eligibility?.now ?? Date.now();
  const channels = [...(eligibility?.channels ?? [])];
  const party = eligibility
    ? {
        partyId: eligibility.partyId,
        audience: eligibility.audience,
        channelId: eligibility.channelId,
        createdById: eligibility.createdById,
      }
    : null;
  return peers.filter((peer) => {
    if (!peer.id || peer.id === myPeerId || inside.has(peer.id)) return false;
    if (kickBlocks(eligibility?.kicks, peer.id, now)) return false;
    if (party && !canSeeParty(party, peer.voiceChannelId, channels, peer.id)) return false;
    return true;
  });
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
