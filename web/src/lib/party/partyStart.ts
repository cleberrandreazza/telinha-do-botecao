import type { PartyState } from './partyTypes';

/**
 * Quem pode tirar a sessão do pause e pôr todo mundo a tocar.
 * Anfitrião e administrador. Sem a flag, viewer comum não inicia vídeo normal.
 * Live do YouTube abre para quem já está na sessão.
 * Espelha `canStartPartyPlayback` do servidor, que é quem decide de verdade.
 */
export function canStartPartyPlayback(
  party: Pick<PartyState, 'createdById' | 'source' | 'participants' | 'admins' | 'viewersCanPlay'>,
  myPeerId: string,
): boolean {
  if (!myPeerId) return false;
  if (party.createdById === myPeerId) return true;
  if (party.admins?.some((admin) => admin.peerId === myPeerId)) return true;
  if (!party.participants.includes(myPeerId)) return false;
  if (party.source.kind === 'youtube' && party.source.live === true) return true;
  return party.viewersCanPlay === true;
}
